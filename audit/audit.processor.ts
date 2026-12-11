import { Logger, OnModuleDestroy } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Interval } from '@nestjs/schedule';
import { Job } from 'bullmq';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import { AuditService, QueuedAuditEntry } from './audit.service';

@Processor(QueueName.AUDIT_QUEUE)
export class AuditQueueProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(AuditQueueProcessor.name);

  constructor(private readonly auditService: AuditService) {
    super();
  }

  async process(job: Job<any, void>): Promise<void> {
    if (job.name === QueueJob.AUDIT_LOG) {
      const entries: QueuedAuditEntry[] = Array.isArray(job.data?.entries)
        ? job.data.entries
        : job.data?.entry
          ? [job.data.entry]
          : [];
      await this.auditService.persistLogs(entries);
    } else if (job.name === QueueJob.AUDIT_CLEANUP) {
      await this.auditService.cleanupExpiredLogs();
    }
  }

  @Interval('audit-cleanup', 24 * 60 * 60 * 1000)
  async scheduledCleanup(): Promise<void> {
    try {
      await this.auditService.cleanupExpiredLogs();
    } catch (err) {
      this.logger.warn('Scheduled audit cleanup failed', err);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
  }
}
