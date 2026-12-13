import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';
import { TypesenseService } from '../typesense.service';

const BACKFILL_JOB_ID_PREFIX = 'search-backfill';

/**
 * Pushes a full reindex when the server starts with a search backend, so pages
 * and attachments written while it was off (or before the driver was enabled)
 * end up in the index. Re-running is idempotent: the jobs upsert, and the job
 * ids keep a restart from queueing the same work twice.
 */
@Injectable()
export class SearchBackfillService implements OnModuleInit {
  private readonly logger = new Logger(SearchBackfillService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly typesenseService: TypesenseService,
    @InjectQueue(QueueName.SEARCH_QUEUE)
    private readonly searchQueue: Queue,
    @InjectQueue(QueueName.ATTACHMENT_QUEUE)
    private readonly attachmentQueue: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.typesenseService.isEnabled()) return;

    try {
      const workspaces = await this.db
        .selectFrom('workspaces')
        .select('id')
        .where('deletedAt', 'is', null)
        .execute();

      for (const workspace of workspaces) {
        await this.searchQueue.add(
          QueueJob.SEARCH_INDEX_PAGES,
          { workspaceId: workspace.id },
          {
            jobId: `${BACKFILL_JOB_ID_PREFIX}-pages-${workspace.id}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        );

        await this.attachmentQueue.add(
          QueueJob.ATTACHMENT_INDEXING,
          { workspaceId: workspace.id },
          {
            jobId: `${BACKFILL_JOB_ID_PREFIX}-attachments-${workspace.id}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Search backfill could not be queued: ${message}`);
    }
  }
}
