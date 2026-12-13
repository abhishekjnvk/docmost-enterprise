import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import {
  IVerificationExpiredNotificationJob,
  IVerificationExpiringNotificationJob,
} from '../../integrations/queue/constants/queue.interface';

const EXPIRING_WINDOW_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * Scans recurring verifications and queues the "review needed" and "expired"
 * notifications. Recipients and de-duplication are handled by the notification
 * processor, so this can run repeatedly.
 */
@Injectable()
export class PageVerificationSchedulerService {
  private readonly logger = new Logger(PageVerificationSchedulerService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    @InjectQueue(QueueName.NOTIFICATION_QUEUE)
    private readonly notificationQueue: Queue,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async handleCron() {
    try {
      await this.reconcile();
    } catch (err) {
      this.logger.error(`Verification reconcile failed: ${err}`);
    }
  }

  async reconcile(): Promise<void> {
    const now = Date.now();
    const windowEnd = new Date(now + EXPIRING_WINDOW_MS);

    const expiring = await this.db
      .selectFrom('pageVerifications')
      .select(['id', 'expiresAt'])
      .where('type', '=', 'expiring')
      .where('invalidatedAt', 'is', null)
      .where('expiresAt', 'is not', null)
      .where('expiresAt', '>', new Date(now))
      .where('expiresAt', '<=', windowEnd)
      .execute();

    for (const verification of expiring) {
      const job: IVerificationExpiringNotificationJob = {
        verificationId: verification.id,
      };
      await this.notificationQueue.add(
        QueueJob.PAGE_VERIFICATION_EXPIRING,
        job,
        { removeOnComplete: true, jobId: `expiring-${verification.id}` },
      );
    }

    const expired = await this.db
      .selectFrom('pageVerifications')
      .select(['id'])
      .where('type', '=', 'expiring')
      .where('invalidatedAt', 'is', null)
      .where('expiresAt', 'is not', null)
      .where('expiresAt', '<=', new Date(now))
      .execute();

    for (const verification of expired) {
      const job: IVerificationExpiredNotificationJob = {
        verificationId: verification.id,
      };
      await this.notificationQueue.add(
        QueueJob.PAGE_VERIFICATION_EXPIRED,
        job,
        { removeOnComplete: true, jobId: `expired-${verification.id}` },
      );
    }
  }
}
