import { Logger, OnModuleDestroy } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';
import { PageSearchService } from '../services/page-search.service';
import { AttachmentSearchService } from '../services/attachment-search.service';

@Processor(QueueName.SEARCH_QUEUE)
export class SearchQueueProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(SearchQueueProcessor.name);

  constructor(
    private readonly pageSearchService: PageSearchService,
    private readonly attachmentSearchService: AttachmentSearchService,
  ) {
    super();
  }

  async process(job: Job<any, void>): Promise<void> {
    const pageIds: string[] = Array.isArray(job.data?.pageIds)
      ? job.data.pageIds
      : job.data?.pageId
        ? [job.data.pageId]
        : [];

    switch (job.name) {
      case QueueJob.PAGE_CREATED:
      case QueueJob.PAGE_UPDATED:
      case QueueJob.PAGE_RESTORED:
      case QueueJob.SEARCH_INDEX_PAGE:
        await this.pageSearchService.indexPages(pageIds);
        break;

      case QueueJob.SEARCH_INDEX_PAGES:
        if (pageIds.length > 0) {
          await this.pageSearchService.indexPages(pageIds);
        } else if (job.data?.workspaceId) {
          await this.pageSearchService.indexWorkspacePages(
            job.data.workspaceId,
          );
        }
        break;

      case QueueJob.SEARCH_INDEX_ATTACHMENT:
      case QueueJob.SEARCH_INDEX_ATTACHMENTS: {
        const attachmentIds: string[] = Array.isArray(job.data?.attachmentIds)
          ? job.data.attachmentIds
          : job.data?.attachmentId
            ? [job.data.attachmentId]
            : [];
        if (attachmentIds.length > 0) {
          await this.attachmentSearchService.indexAttachments(attachmentIds);
        } else if (job.data?.workspaceId) {
          await this.attachmentSearchService.indexWorkspaceAttachments(
            job.data.workspaceId,
          );
        }
        break;
      }

      case QueueJob.SEARCH_REMOVE_ASSET: {
        const attachmentIds: string[] = Array.isArray(job.data?.attachmentIds)
          ? job.data.attachmentIds
          : job.data?.attachmentId
            ? [job.data.attachmentId]
            : [];
        await this.attachmentSearchService.removeAttachments(attachmentIds);
        break;
      }

      case QueueJob.PAGE_SOFT_DELETED:
      case QueueJob.PAGE_DELETED:
      case QueueJob.SEARCH_REMOVE_PAGE:
        await this.pageSearchService.removePages(pageIds);
        break;

      case QueueJob.SPACE_DELETED:
        if (job.data?.spaceId) {
          await this.pageSearchService.removeBySpace(job.data.spaceId);
        }
        break;

      case QueueJob.WORKSPACE_DELETED:
        if (job.data?.workspaceId) {
          await this.pageSearchService.removeByWorkspace(job.data.workspaceId);
        }
        break;

      case QueueJob.TYPESENSE_FLUSH:
        await this.pageSearchService.flushAll();
        break;

      default:
        this.logger.debug(`Unhandled search queue job: ${job.name}`);
        break;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
  }
}
