import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { JwtService } from '@nestjs/jwt';
import { Interval } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { v7 as uuid7 } from 'uuid';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { Feature } from '../../common/features';
import { sanitizeFileName } from '../../common/helpers';
import { getProsemirrorContent } from '../../common/helpers/prosemirror/utils';
import {
  JwtPdfExportDownloadPayload,
  JwtPdfRenderPayload,
  JwtType,
} from '../../core/auth/dto/jwt-payload';
import { TokenService } from '../../core/auth/services/token.service';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { DomainService } from '../../integrations/environment/domain.service';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import {
  FileTaskStatus,
  FileTaskType,
  getFileTaskFolderPath,
} from '../../integrations/import/utils/file.utils';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import { StorageService } from '../../integrations/storage/storage.service';

@Injectable()
export class PdfExportService {
  private readonly logger = new Logger(PdfExportService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly storageService: StorageService,
    private readonly tokenService: TokenService,
    private readonly jwtService: JwtService,
    private readonly domainService: DomainService,
    private readonly environmentService: EnvironmentService,
    private readonly licenseCheckService: LicenseCheckService,
    @InjectQueue(QueueName.FILE_TASK_QUEUE)
    private readonly fileTaskQueue: Queue,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private isEnabled(workspace?: Workspace | null): boolean {
    if (process.env.LOCAL_PDF_EXPORT_ENABLED === 'true') {
      return true;
    }
    if (!workspace) return false;
    return this.licenseCheckService.hasFeature(
      workspace.licenseKey,
      Feature.PDF_EXPORT,
      workspace.plan,
    );
  }

  async enqueuePdfExport(
    pageId: string,
    user: User,
    workspace: Workspace,
  ) {
    if (!this.isEnabled(workspace)) {
      throw new ForbiddenException('This feature requires a valid license');
    }

    const page = await this.pageRepo.findById(pageId, { includeContent: false });
    if (!page || page.workspaceId !== workspace.id || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    await this.pageAccessService.validateCanView(page, user);
    await this.pageAccessService.validateCanExport(page.spaceId, workspace.id);

    const fileTaskId = uuid7();
    const safeTitle = sanitizeFileName(page.title || 'page') || 'page';
    const fileName = `${safeTitle}.pdf`;
    const filePath = `${getFileTaskFolderPath(
      FileTaskType.Export,
      workspace.id,
    )}/${fileTaskId}/${fileName}`;

    await this.db
      .insertInto('fileTasks')
      .values({
        id: fileTaskId,
        type: FileTaskType.Export,
        source: 'pdf',
        status: FileTaskStatus.Processing,
        fileName,
        filePath,
        fileExt: '.pdf',
        creatorId: user.id,
        spaceId: page.spaceId,
        pageId: page.id,
        workspaceId: workspace.id,
      })
      .execute();

    await this.fileTaskQueue.add(QueueJob.PDF_EXPORT_TASK, { fileTaskId });

    await this.auditService.log({
      event: AuditEvent.PAGE_EXPORTED,
      resourceType: AuditResource.PAGE,
      resourceId: page.id,
      spaceId: page.spaceId,
      metadata: { format: 'pdf', title: page.title, fileTaskId },
    });

    const downloadToken = await this.tokenService.generatePdfExportDownloadToken(
      fileTaskId,
      workspace.id,
    );

    return {
      fileTaskId,
      downloadUrl: `/api/pdf-export/download/${fileTaskId}?token=${encodeURIComponent(downloadToken)}`,
    };
  }

  async getRenderData(pageId: string, token: string, workspace: Workspace) {
    let payload: JwtPdfRenderPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPdfRenderPayload>(token, {
        secret: this.environmentService.getAppSecret(),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired PDF render token');
    }

    if (
      payload?.type !== JwtType.PDF_RENDER ||
      payload.pageId !== pageId ||
      (workspace && payload.workspaceId !== workspace.id)
    ) {
      throw new UnauthorizedException('Invalid PDF render token');
    }

    const page = await this.pageRepo.findById(pageId, { includeContent: true });
    if (!page || page.workspaceId !== payload.workspaceId || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    return {
      pageId: page.id,
      title: page.title,
      content: getProsemirrorContent(page.content),
    };
  }

  /**
   * Called dynamically by core FileTaskProcessor for QueueJob.PDF_EXPORT_TASK.
   */
  async generateAndStorePdf(fileTaskId: string): Promise<void> {
    const fileTask = await this.db
      .selectFrom('fileTasks')
      .selectAll()
      .where('id', '=', fileTaskId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!fileTask || !fileTask.pageId) {
      throw new NotFoundException('Export file task not found');
    }

    const workspace = await this.workspaceRepo.findById(fileTask.workspaceId, {
      withLicenseKey: true,
    });
    if (!workspace || !this.isEnabled(workspace)) {
      throw new ForbiddenException('PDF export is not enabled');
    }

    const gotenbergUrl = this.environmentService.getGotenbergUrl();
    if (!gotenbergUrl) {
      throw new BadRequestException(
        'GOTENBERG_URL must be configured for server-side PDF export',
      );
    }

    const renderToken = await this.tokenService.generatePdfRenderToken(
      fileTask.pageId,
      workspace.id,
    );
    const appBaseUrl = this.domainService.getUrl(workspace.hostname);
    const renderUrl = `${appBaseUrl}/pdf-render/${fileTask.pageId}?token=${encodeURIComponent(renderToken)}`;

    const form = new FormData();
    form.append('url', renderUrl);
    form.append('waitDelay', '1s');
    form.append('printBackground', 'true');

    const response = await fetch(
      `${gotenbergUrl.replace(/\/+$/, '')}/forms/chromium/convert/url`,
      {
        method: 'POST',
        body: form,
      },
    );

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(
        `Gotenberg PDF conversion failed (${response.status}): ${detail.slice(0, 200)}`,
      );
    }

    const pdfBuffer = Buffer.from(await response.arrayBuffer());
    await this.storageService.upload(fileTask.filePath, pdfBuffer);

    await this.db
      .updateTable('fileTasks')
      .set({
        status: FileTaskStatus.Success,
        fileSize: pdfBuffer.length,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where('id', '=', fileTask.id)
      .execute();
  }

  async downloadExport(
    fileTaskId: string,
    token: string | undefined,
    user: User | undefined,
    workspace: Workspace,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const fileTask = await this.db
      .selectFrom('fileTasks')
      .selectAll()
      .where('id', '=', fileTaskId)
      .where('workspaceId', '=', workspace.id)
      .where('type', '=', FileTaskType.Export)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!fileTask || fileTask.status !== FileTaskStatus.Success) {
      throw new NotFoundException('PDF export not found');
    }

    if (token) {
      try {
        const payload =
          await this.jwtService.verifyAsync<JwtPdfExportDownloadPayload>(token, {
            secret: this.environmentService.getAppSecret(),
          });
        if (
          payload?.type !== JwtType.PDF_EXPORT_DOWNLOAD ||
          payload.fileTaskId !== fileTaskId ||
          payload.workspaceId !== workspace.id
        ) {
          throw new UnauthorizedException();
        }
      } catch {
        throw new UnauthorizedException('Invalid download token');
      }
    } else if (user && fileTask.pageId) {
      const page = await this.pageRepo.findById(fileTask.pageId, {
        includeContent: false,
      });
      if (!page || page.deletedAt) {
        throw new NotFoundException('Page not found');
      }
      await this.pageAccessService.validateCanView(page, user);
    } else {
      throw new UnauthorizedException('Authentication required');
    }

    const buffer = await this.storageService.read(fileTask.filePath);
    return {
      buffer,
      fileName: fileTask.fileName,
    };
  }

  /**
   * Called dynamically by core FileTaskProcessor for QueueJob.PDF_EXPORT_CLEANUP.
   */
  async cleanupExpiredExports(): Promise<number> {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const expired = await this.db
      .selectFrom('fileTasks')
      .select(['id', 'filePath'])
      .where('type', '=', FileTaskType.Export)
      .where('deletedAt', 'is', null)
      .where('createdAt', '<', cutoff)
      .execute();

    for (const row of expired) {
      await this.storageService.delete(row.filePath).catch(() => undefined);
      await this.db
        .updateTable('fileTasks')
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where('id', '=', row.id)
        .execute();
    }

    return expired.length;
  }

  @Interval('pdf-export-cleanup', 6 * 60 * 60 * 1000)
  async scheduledCleanup() {
    try {
      await this.cleanupExpiredExports();
    } catch (err) {
      this.logger.warn('Scheduled PDF export cleanup failed', err);
    }
  }
}
