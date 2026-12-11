import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import {
  extractText,
  processPdfWithImages,
} from '@docmost/pdf-inspector';
import { markdownToHtml } from '@docmost/editor-ext';
import { AttachmentRepo } from '@docmost/db/repos/attachment/attachment.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { StorageService } from '../../integrations/storage/storage.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { Feature } from '../../common/features';
import { uploadImportedImage } from './import-image.helper';

@Injectable()
export class PdfImportService {
  private readonly logger = new Logger(PdfImportService.name);

  constructor(
    private readonly storageService: StorageService,
    private readonly attachmentRepo: AttachmentRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly licenseCheckService: LicenseCheckService,
  ) {}

  private async ensureEnabled(workspaceId: string): Promise<void> {
    if (process.env.LOCAL_PDF_IMPORT_ENABLED === 'true') {
      return;
    }
    const workspace = await this.workspaceRepo.findById(workspaceId);
    if (
      !workspace ||
      !this.licenseCheckService.hasFeature(
        workspace.licenseKey,
        Feature.PDF_IMPORT,
        workspace.plan,
      )
    ) {
      throw new ForbiddenException('This feature requires a valid license');
    }
  }

  async convertPdfToHtml(
    fileBuffer: Buffer,
    workspaceId: string,
    spaceId: string,
    pageId: string,
    userId: string,
  ): Promise<string> {
    await this.ensureEnabled(workspaceId);

    const parsed = processPdfWithImages(fileBuffer);
    let markdown = parsed.markdown ?? '';

    if (!markdown.trim()) {
      const fallbackText = extractText(fileBuffer)?.trim();
      markdown = fallbackText ?? '';
    }

    if (markdown && Array.isArray(parsed.images) && parsed.images.length > 0) {
      const replacementByPlaceholder = new Map<string, string>();
      const referencedIndices = new Set<number>();

      for (const match of markdown.matchAll(/pdf-image:\/\/(\d+)/g)) {
        referencedIndices.add(Number(match[1]));
      }

      for (const idx of referencedIndices) {
        const img = parsed.images[idx];
        if (!img?.data?.length) continue;

        const isJpeg = String(img.format ?? '').toLowerCase() === 'jpeg';
        const contentType = isJpeg ? 'image/jpeg' : 'image/png';

        try {
          const url = await uploadImportedImage({
            storageService: this.storageService,
            attachmentRepo: this.attachmentRepo,
            buffer: Buffer.from(img.data),
            contentType,
            baseName: `pdf-page-${img.page}-image-${idx + 1}`,
            workspaceId,
            spaceId,
            pageId,
            userId,
          });
          replacementByPlaceholder.set(`pdf-image://${idx}`, url);
        } catch (err) {
          this.logger.warn(
            `Failed to upload extracted PDF image pdf-image://${idx}`,
            err,
          );
        }
      }

      markdown = markdown.replace(/pdf-image:\/\/(\d+)/g, (full) => {
        return replacementByPlaceholder.get(full) ?? '';
      });
    }

    if (!markdown.trim()) {
      return '<p></p>';
    }

    const html = await markdownToHtml(markdown);
    return html?.trim() || '<p></p>';
  }
}
