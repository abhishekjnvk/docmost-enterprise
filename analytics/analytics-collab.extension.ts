import { Injectable, Logger } from '@nestjs/common';
import { connectedPayload, Extension } from '@hocuspocus/server';
import { InjectKysely } from 'nestjs-kysely';
import { RedisService } from '@nestjs-labs/nestjs-ioredis';
import { sql } from 'kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { Feature } from '../../common/features';
import { LicenseService } from '../licence/license.service';

/** One counted view per reader and page inside this window. */
const VIEW_DEDUPE_SECONDS = 30 * 60;
const WORKSPACE_CACHE_MS = 60_000;

type AnalyticsCollabUser = {
  id: string;
  workspaceId: string;
};

type AnalyticsCollabPage = {
  id: string;
  spaceId: string;
  deletedAt?: Date | null;
};

export type AnalyticsCollabContext = {
  user?: AnalyticsCollabUser;
  page?: AnalyticsCollabPage;
};

/**
 * Counts a page view.
 *
 * A view is a reader who opened the page: the collaboration server is the one
 * place that sees every open, whether the reader can edit or only read. Reloads
 * and reconnects inside half an hour belong to the same visit, so they are
 * caught by a short Redis claim before a row is written.
 */
@Injectable()
export class AnalyticsCollabExtension implements Extension {
  private readonly logger = new Logger(AnalyticsCollabExtension.name);
  private readonly workspaces = new Map<
    string,
    { enabled: boolean; expiresAt: number }
  >();

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly redisService: RedisService,
    private readonly licenseService: LicenseService,
  ) {}

  async connected({
    context,
  }: connectedPayload<AnalyticsCollabContext>): Promise<void> {
    try {
      await this.recordView(context);
    } catch (error) {
      // Counting must never keep a reader out of a page.
      this.logger.warn({ error }, 'Failed to record a page view');
    }
  }

  private async recordView(
    context?: AnalyticsCollabContext | null,
  ): Promise<void> {
    const user = context?.user;
    const page = context?.page;
    if (!user?.id || !user.workspaceId || !page?.id || !page.spaceId) return;
    if (page.deletedAt) return;

    if (!this.isLicensed()) return;
    if (!(await this.isWorkspaceEnabled(user.workspaceId))) return;
    if (!(await this.claimView(user.id, page.id))) return;

    await this.db
      .insertInto('pageViews')
      .values({
        workspaceId: user.workspaceId,
        spaceId: page.spaceId,
        pageId: page.id,
        userId: user.id,
      })
      .execute();
  }

  private isLicensed(): boolean {
    return this.licenseService.hasFeature(undefined, Feature.ANALYTICS);
  }

  private async isWorkspaceEnabled(workspaceId: string): Promise<boolean> {
    const cached = this.workspaces.get(workspaceId);
    if (cached && cached.expiresAt > Date.now()) return cached.enabled;

    const { rows } = await sql<{ disabled: boolean }>`
      SELECT coalesce((settings->'analytics'->>'disabled')::boolean, false) AS disabled
      FROM workspaces
      WHERE id = ${workspaceId}
    `.execute(this.db);

    const enabled = rows.length > 0 && rows[0].disabled !== true;
    this.workspaces.set(workspaceId, {
      enabled,
      expiresAt: Date.now() + WORKSPACE_CACHE_MS,
    });

    return enabled;
  }

  /** Returns false when this reader already counted as a view of this page. */
  private async claimView(userId: string, pageId: string): Promise<boolean> {
    try {
      const redis = this.redisService.getOrThrow();
      const claimed = await redis.set(
        `analytics:view:${userId}:${pageId}`,
        '1',
        'EX',
        VIEW_DEDUPE_SECONDS,
        'NX',
      );

      return claimed === 'OK';
    } catch {
      // Without Redis, count the view rather than losing it.
      return true;
    }
  }
}
