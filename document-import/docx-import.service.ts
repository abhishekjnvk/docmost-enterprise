import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import * as mammoth from 'mammoth';
import { AttachmentRepo } from '@docmost/db/repos/attachment/attachment.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { StorageService } from '../../integrations/storage/storage.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { Feature } from '../../common/features';
import { uploadImportedImage } from './import-image.helper';

@Injectable()
export class DocxImportService {
  private readonly logger = new Logger(DocxImportService.name);

  constructor(
    private readonly storageService: StorageService,
    private readonly attachmentRepo: AttachmentRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly licenseCheckService: LicenseCheckService,
  ) {}

  private async ensureEnabled(workspaceId: string): Promise<void> {
    if (process.env.LOCAL_DOCX_IMPORT_ENABLED === 'true') {
      return;
    }
    const workspace = await this.workspaceRepo.findById(workspaceId);
    if (
      !workspace ||
      !this.licenseCheckService.hasFeature(
        workspace.licenseKey,
        Feature.DOCX_IMPORT,
        workspace.plan,
      )
    ) {
      throw new ForbiddenException('This feature requires a valid license');
    }
  }

  async convertDocxToHtml(
    fileBuffer: Buffer,
    workspaceId: string,
    spaceId: string,
    pageId: string,
    userId: string,
  ): Promise<string> {
    await this.ensureEnabled(workspaceId);

    let imageCounter = 0;

    const result = await mammoth.convertToHtml(
      { buffer: fileBuffer },
      {
        convertImage: mammoth.images.imgElement(async (image) => {
          imageCounter += 1;
          try {
            const buffer = await image.read();
            const src = await uploadImportedImage({
              storageService: this.storageService,
              attachmentRepo: this.attachmentRepo,
              buffer,
              contentType: image.contentType,
              baseName: `docx-image-${imageCounter}`,
              workspaceId,
              spaceId,
              pageId,
              userId,
            });
            return { src };
          } catch (err) {
            this.logger.warn(
              `Failed to upload embedded DOCX image #${imageCounter}`,
              err,
            );
            return { src: '' };
          }
        }),
      },
    );

    if (result.messages?.length) {
      this.logger.debug(
        `DOCX conversion warnings (${result.messages.length}): ${result.messages
          .slice(0, 5)
          .map((m) => m.message)
          .join('; ')}`,
      );
    }

    const html = result.value?.trim();
    return html || '<p></p>';
  }
}
