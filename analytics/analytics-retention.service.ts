import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RedisService } from '@nestjs-labs/nestjs-ioredis';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { toCount } from './analytics-period';

/** Rows removed per statement, so a large purge stays off the long locks. */
const RETENTION_BATCH = 5_000;
const RETENTION_TABLES = ['page_views', 'search_queries'] as const;

export function retentionCutoff(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

/**
 * Drops analytics rows older than the retention each workspace chose. The
 * default (730 days) comes from the workspace column, so a workspace that never
 * touched the setting still gets trimmed.
 */
@Injectable()
export class AnalyticsRetentionService {
  private readonly logger = new Logger(AnalyticsRetentionService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly redisService: RedisService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    timeZone: 'UTC',
    waitForCompletion: true,
  })
  async trimExpiredActivity(): Promise<void> {
    const day = Math.floor(Date.now() / 86_400_000);

    try {
      const redis = this.redisService.getOrThrow();
      const claimed = await redis.set(
        `analytics:retention:${day}`,
        '1',
        'EX',
        86_400,
        'NX',
      );
      if (!claimed) return;
    } catch (error) {
      this.logger.warn({ error }, 'Could not claim the retention run');
    }

    const { rows } = await sql<{ id: string; days: number | null }>`
      SELECT id, analytics_retention_days AS days
      FROM workspaces
    `.execute(this.db);

    for (const workspace of rows) {
      if (!workspace.days || workspace.days <= 0) continue;

      try {
        await this.trimWorkspace(workspace.id, workspace.days);
      } catch (error) {
        this.logger.error(
          { error, workspaceId: workspace.id },
          'Analytics retention failed for a workspace',
        );
      }
    }
  }

  private async trimWorkspace(
    workspaceId: string,
    days: number,
  ): Promise<void> {
    for (const table of RETENTION_TABLES) {
      for (;;) {
        const { rows } = await sql<{ removed: number }>`
          WITH trimmed AS (
            DELETE FROM ${sql.raw(table)}
            WHERE ctid IN (
              SELECT ctid
              FROM ${sql.raw(table)}
              WHERE workspace_id = ${workspaceId}
                AND created_at < ${retentionCutoff(days)}
              LIMIT ${RETENTION_BATCH}
            )
            RETURNING 1
          )
          SELECT count(*)::int AS removed FROM trimmed
        `.execute(this.db);

        if (toCount(rows[0]?.removed) < RETENTION_BATCH) break;
      }
    }
  }
}
