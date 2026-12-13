import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';

/**
 * Formula values are stored, so a formula that reads the clock (`today()` or
 * `now()`) would keep yesterday's value until a row changed. Recomputing the
 * bases that use one at UTC midnight keeps the stored value correct.
 */
@Injectable()
export class BaseFormulaRefreshService {
  private readonly logger = new Logger(BaseFormulaRefreshService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    @InjectQueue(QueueName.BASE_QUEUE)
    private readonly baseQueue: Queue,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, { timeZone: 'UTC' })
  async handleDailyRefresh(): Promise<void> {
    try {
      await this.enqueueVolatileBases();
    } catch (err) {
      this.logger.error(`Formula refresh could not be queued: ${err}`);
    }
  }

  /** Queues one recompute per base holding a clock-reading formula. */
  async enqueueVolatileBases(): Promise<number> {
    const rows = await this.db
      .selectFrom('baseProperties')
      .select('pageId')
      .distinct()
      .where('type', '=', 'formula')
      .where('deletedAt', 'is', null)
      .where(sql<boolean>`type_options->>'volatile' is not null`)
      .execute();

    const day = new Date().toISOString().slice(0, 10);
    for (const row of rows) {
      await this.baseQueue.add(
        QueueJob.BASE_FORMULA_REFRESH,
        { pageId: row.pageId },
        {
          jobId: `base-formula-refresh-${row.pageId}-${day}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    }

    return rows.length;
  }
}
