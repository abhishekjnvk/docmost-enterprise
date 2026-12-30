import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql, type RawBuilder } from 'kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { Page, User, Workspace } from '@docmost/db/types/entity.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { Feature } from '../../common/features';
import { UserRole } from '../../common/helpers/types/permission';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import {
  fillBuckets,
  normalizeTimeZone,
  resolveAnalyticsWindow,
  shiftDayKey,
  zoneOffsetMs,
  toCount,
  toIso,
  type AnalyticsInterval,
  type AnalyticsRange,
  type AnalyticsWindow,
} from './analytics-period';
import {
  ActivitySeriesPoint,
  ActivityTotals,
  AnalyticsMembers,
  AnalyticsOverview,
  AnalyticsPage,
  AnalyticsPages,
  AnalyticsSearches,
  AnalyticsSpace,
  AnalyticsSpaces,
  AnalyticsUser,
  HeatmapCell,
  MemberActivityRow,
  MemberSortKey,
  PageActivityRow,
  PageAnalytics,
  PageViewers,
  SearchQueryRow,
  SearchTotals,
  SpaceActivityRow,
  ViewSeriesPoint,
  ViewTotals,
} from './analytics.types';
import {
  AnalyticsMembersDto,
  PageAnalyticsDto,
  PageAnalyticsSummaryDto,
  PageViewersDto,
  SearchTrackingDto,
  SpaceAnalyticsDto,
  SpaceMembersDto,
} from './dto/analytics.dto';

const PAGE_VIEWER_LIMIT = 10;
const RANKING_LIMIT = 5;
const PAGE_REPORT_LIMIT = 1000;
const SEARCH_QUERY_LIMIT = 20;
const SEARCH_ZERO_RESULT_LIMIT = 10;
const DEFAULT_MEMBER_LIMIT = 25;
/** Two dates a year apart are enough to tell a zone with DST from one without. */
const ZONE_PROBES = [
  new Date('2026-01-01T00:00:00.000Z'),
  new Date('2026-07-01T00:00:00.000Z'),
] as const;
const DATABASE_ZONES_TTL_MS = 60 * 60 * 1000;

/** The window plus the zone name the SQL bucket expressions have to use. */
type ReportWindow = AnalyticsWindow & { databaseTimeZone: string };

/** A report either covers the workspace, one space, or one page. */
type AnalyticsScope = {
  workspaceId: string;
  spaceId?: string;
  pageId?: string;
};

type ScopeKind = 'workspace' | 'space';

type Row = Record<string, unknown>;

function analyticsUser(row: Row): AnalyticsUser {
  return {
    id: row.id as string,
    name: (row.name as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    avatarUrl: (row.avatarUrl as string | null) ?? null,
    deleted: row.deleted === true,
  };
}

function analyticsPage(row: Row): AnalyticsPage {
  return {
    id: row.id as string,
    slugId: row.slugId as string,
    title: (row.title as string | null) ?? null,
    icon: (row.icon as string | null) ?? null,
    isBase: row.isBase === true,
    spaceId: row.spaceId as string,
    spaceName: (row.spaceName as string | null) ?? null,
    spaceSlug: (row.spaceSlug as string) ?? '',
    createdAt: toIso(row.createdAt) ?? new Date(0).toISOString(),
    updatedAt: toIso(row.updatedAt) ?? new Date(0).toISOString(),
  };
}

function analyticsSpace(row: Row): AnalyticsSpace {
  return {
    id: row.id as string,
    name: (row.name as string | null) ?? null,
    slug: row.slug as string,
    logo: (row.logo as string | null) ?? null,
    isPersonal: row.isPersonal === true,
    archivedAt: toIso(row.archivedAt),
  };
}

function isWorkspaceAdmin(user: User): boolean {
  return user.role === UserRole.OWNER || user.role === UserRole.ADMIN;
}

function encodeCursor(offset: number): string {
  return Buffer.from(`v1:${offset}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor?: string | null): number {
  if (!cursor) return 0;

  try {
    const [version, raw] = Buffer.from(cursor, 'base64url')
      .toString('utf8')
      .split(':');
    const offset = Number(raw);
    if (version !== 'v1' || !Number.isInteger(offset) || offset < 0) return 0;

    return offset;
  } catch {
    return 0;
  }
}

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);
  /** Offsets, in seconds, of every zone Postgres knows at the probe dates. */
  private databaseZoneOffsets: Map<string, number[]> | null = null;
  private databaseZonesExpiresAt = 0;
  /** Zones already mapped onto a name Postgres accepts. */
  private readonly resolvedTimeZones = new Map<
    string,
    { display: string; database: string }
  >();

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly licenseCheckService: LicenseCheckService,
  ) {}

  /* ---------------------------------------------------------------- access */

  private ensureLicensed(workspace: Workspace, feature: string): void {
    if (
      !this.licenseCheckService.hasFeature(
        workspace.licenseKey,
        feature,
        workspace.plan,
      )
    ) {
      throw new ForbiddenException('This feature requires a valid license');
    }
  }

  private ensureAnalyticsEnabled(workspace: Workspace): void {
    const settings = (workspace.settings ?? {}) as {
      analytics?: { disabled?: boolean };
    };
    if (settings.analytics?.disabled === true) {
      throw new ForbiddenException('Analytics is disabled in this workspace');
    }
  }

  private ensureWorkspaceAdmin(user: User, workspace: Workspace): void {
    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (
      ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }
  }

  private async ensureSpaceAdmin(
    user: User,
    workspace: Workspace,
    spaceId: string,
  ): Promise<void> {
    const space = await this.spaceRepo.findById(spaceId, workspace.id);
    if (!space || space.deletedAt) {
      throw new NotFoundException('Space not found');
    }

    const ability = await this.spaceAbility.createForUser(user, spaceId);
    if (
      ability.cannot(SpaceCaslAction.Manage, SpaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }
  }

  private async requirePage(
    pageId: string,
    workspace: Workspace,
  ): Promise<Page> {
    const page = await this.pageRepo.findById(pageId, { includeSpace: true });
    if (!page || page.workspaceId !== workspace.id || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    return page;
  }

  private async requireVisiblePageAnalytics(
    dto: { pageId: string },
    user: User,
    workspace: Workspace,
  ): Promise<Page> {
    const page = await this.requirePage(dto.pageId, workspace);
    this.ensureAnalyticsEnabled(workspace);
    await this.pageAccessService.validateCanViewAnalytics(
      page,
      user,
      workspace,
    );

    return page;
  }

  private workspaceScope(workspace: Workspace): AnalyticsScope {
    return { workspaceId: workspace.id };
  }

  /* ---------------------------------------------------------------- window */

  private async earliestActivity(scope: AnalyticsScope): Promise<Date | null> {
    const { rows } = await sql<{ first: Date | null }>`
      SELECT min(created_at) AS first
      FROM (
        SELECT created_at FROM page_views WHERE ${this.scopeWhere('page_views', scope, null)}
        ${
          scope.spaceId || scope.pageId
            ? sql``
            : sql`UNION ALL SELECT created_at FROM search_queries WHERE ${this.scopeWhere('search_queries', scope, null)}`
        }
        UNION ALL
        SELECT created_at FROM pages WHERE ${this.scopeWhere('pages', scope, null)}
          AND deleted_at IS NULL
      ) activity
    `.execute(this.db);

    const first = rows[0]?.first;
    return first ? new Date(first) : null;
  }

  private async window(scope: AnalyticsScope, params: {
    days: 7 | 28 | 90 | 365 | 'all';
    timezone: string;
    to?: string;
  }): Promise<ReportWindow> {
    const timeZone = await this.resolveTimeZone(params.timezone);

    return {
      ...resolveAnalyticsWindow(
        { ...params, timezone: timeZone.display },
        await this.earliestActivity(scope),
      ),
      databaseTimeZone: timeZone.database,
    };
  }

  /**
   * Maps the zone the browser sent onto one Postgres can bucket with.
   *
   * Browsers still report retired names (`Asia/Calcutta`, `Europe/Kiev`) and
   * Node's ICU canonicalises towards exactly those, while Postgres ships only
   * the current names. Rather than keep an alias list, the zone is matched by
   * its offsets at two dates a year apart, which is what decides which bucket a
   * view falls into anyway.
   */
  private async resolveTimeZone(
    requested: string,
  ): Promise<{ display: string; database: string }> {
    const zone = normalizeTimeZone(requested);
    const known = this.resolvedTimeZones.get(zone);
    if (known) return known;

    const zones = await this.databaseTimeZones();
    let timeZone: { display: string; database: string };

    if (zones.has(zone)) {
      timeZone = { display: zone, database: zone };
    } else {
      const equivalent = this.matchZoneByOffset(zones, zone);
      if (equivalent) {
        // Same rules, so the report keeps the reader's own zone name.
        timeZone = { display: zone, database: equivalent };
      } else {
        this.logger.warn(
          `Time zone "${zone}" is unknown to Postgres, reporting in UTC`,
        );
        timeZone = { display: 'UTC', database: 'UTC' };
      }
    }

    this.resolvedTimeZones.set(zone, timeZone);

    return timeZone;
  }

  private matchZoneByOffset(
    zones: Map<string, number[]>,
    zone: string,
  ): string | undefined {
    const [winter, summer] = ZONE_PROBES.map((probe) =>
      Math.round(zoneOffsetMs(probe, zone) / 1000),
    );
    const region = zone.split('/')[0];
    let fallback: string | undefined;

    for (const [name, offsets] of zones) {
      if (offsets[0] !== winter || offsets[1] !== summer) continue;
      // Same region first, so Asia/Calcutta resolves to Asia/Kolkata rather
      // than to any other zone that happens to share the offset.
      if (name.split('/')[0] === region) return name;
      fallback ??= name;
    }

    return fallback;
  }

  private async databaseTimeZones(): Promise<Map<string, number[]>> {
    if (
      this.databaseZoneOffsets &&
      this.databaseZonesExpiresAt > Date.now()
    ) {
      return this.databaseZoneOffsets;
    }

    const { rows } = await sql<{
      name: string;
      winter: number;
      summer: number;
    }>`
      SELECT name,
             (extract(epoch FROM (${ZONE_PROBES[0]}::timestamptz AT TIME ZONE name))
               - extract(epoch FROM ${ZONE_PROBES[0]}::timestamptz))::int AS winter,
             (extract(epoch FROM (${ZONE_PROBES[1]}::timestamptz AT TIME ZONE name))
               - extract(epoch FROM ${ZONE_PROBES[1]}::timestamptz))::int AS summer
      FROM pg_timezone_names
    `.execute(this.db);

    const zones = new Map<string, number[]>();
    for (const row of rows) {
      zones.set(row.name, [toCount(row.winter), toCount(row.summer)]);
    }

    this.databaseZoneOffsets = zones;
    this.databaseZonesExpiresAt = Date.now() + DATABASE_ZONES_TTL_MS;

    return zones;
  }

  /* ------------------------------------------------------------------ sql */

  /**
   * The window predicate every activity table shares: they all carry
   * `workspace_id`, `space_id`, `page_id` and `created_at`.
   */
  private scopeWhere(
    alias: string,
    scope: AnalyticsScope,
    start: Date | null,
    end?: Date,
  ): RawBuilder<unknown> {
    const table = sql.raw(alias);
    // The pages table is keyed by its own id, the activity tables by page_id.
    const pageColumn = sql.raw(alias === 'pages' ? 'id' : 'page_id');

    return sql`${table}.workspace_id = ${scope.workspaceId}
      ${scope.spaceId ? sql`AND ${table}.space_id = ${scope.spaceId}` : sql``}
      ${scope.pageId ? sql`AND ${table}.${pageColumn} = ${scope.pageId}` : sql``}
      ${start ? sql`AND ${table}.created_at >= ${start}` : sql``}
      ${start && end ? sql`AND ${table}.created_at < ${end}` : sql``}`;
  }

  private async rows<T>(query: RawBuilder<unknown>): Promise<T[]> {
    const result = await query.execute(this.db);
    return result.rows as unknown as T[];
  }

  private bucketExpression(
    interval: AnalyticsInterval,
    timezone: string,
  ): RawBuilder<unknown> {
    const unit = sql.raw(`'${interval}'`);

    return sql`to_char(date_trunc(${unit}, created_at AT TIME ZONE ${timezone}), 'YYYY-MM-DD')`;
  }

  /* -------------------------------------------------------------- metrics */

  private async viewTotals(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): Promise<ViewTotals> {
    const { rows } = await sql<{
      views: number;
      viewers: number;
      pages: number;
    }>`
      SELECT count(*)::int AS views,
             count(DISTINCT user_id)::int AS viewers,
             count(DISTINCT page_id)::int AS pages
      FROM page_views
      WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
    `.execute(this.db);

    const row = rows[0];

    return {
      views: toCount(row?.views),
      viewers: toCount(row?.viewers),
      pages: toCount(row?.pages),
    };
  }

  private async activityTotals(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): Promise<ActivityTotals> {
    const [views, edits, created, comments, activeMembers] = await Promise.all([
      this.viewTotals(scope, range),
      this.editTotals(scope, range),
      this.createdTotals(scope, range),
      this.commentTotals(scope, range),
      this.activeMemberCount(scope, range),
    ]);

    return {
      ...views,
      edits: edits.edits,
      editors: edits.editors,
      pagesEdited: edits.pagesEdited,
      pagesCreated: created,
      comments,
      activeMembers,
    };
  }

  private async editTotals(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): Promise<{ edits: number; editors: number; pagesEdited: number }> {
    const { rows } = await sql<{
      edits: number;
      editors: number;
      pagesEdited: number;
    }>`
      SELECT count(*)::int AS edits,
             count(DISTINCT last_updated_by_id)::int AS editors,
             count(DISTINCT page_id)::int AS "pagesEdited"
      FROM page_history
      WHERE ${this.scopeWhere('page_history', scope, range.start, range.end)}
    `.execute(this.db);

    return {
      edits: toCount(rows[0]?.edits),
      editors: toCount(rows[0]?.editors),
      pagesEdited: toCount(rows[0]?.pagesEdited),
    };
  }

  private async createdTotals(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): Promise<number> {
    const { rows } = await sql<{ pages: number }>`
      SELECT count(*)::int AS pages
      FROM pages
      WHERE ${this.scopeWhere('pages', scope, range.start, range.end)}
        AND deleted_at IS NULL
    `.execute(this.db);

    return toCount(rows[0]?.pages);
  }

  private async commentTotals(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): Promise<number> {
    const { rows } = await sql<{ comments: number }>`
      SELECT count(*)::int AS comments
      FROM comments
      WHERE ${this.scopeWhere('comments', scope, range.start, range.end)}
        AND deleted_at IS NULL
    `.execute(this.db);

    return toCount(rows[0]?.comments);
  }

  private async activeMemberCount(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): Promise<number> {
    const { rows } = await sql<{ members: number }>`
      SELECT count(DISTINCT user_id)::int AS members
      FROM (
        SELECT user_id FROM page_views
          WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
        UNION
        SELECT last_updated_by_id AS user_id FROM page_history
          WHERE ${this.scopeWhere('page_history', scope, range.start, range.end)}
            AND last_updated_by_id IS NOT NULL
        UNION
        SELECT creator_id AS user_id FROM pages
          WHERE ${this.scopeWhere('pages', scope, range.start, range.end)}
            AND deleted_at IS NULL AND creator_id IS NOT NULL
        UNION
        SELECT creator_id AS user_id FROM comments
          WHERE ${this.scopeWhere('comments', scope, range.start, range.end)}
            AND deleted_at IS NULL AND creator_id IS NOT NULL
      ) activity
    `.execute(this.db);

    return toCount(rows[0]?.members);
  }

  private viewSeriesQuery(
    scope: AnalyticsScope,
    range: AnalyticsRange,
    interval: AnalyticsInterval,
    timezone: string,
  ): RawBuilder<unknown> {
    return sql<{ bucket: string; views: number; viewers: number }>`
      SELECT ${this.bucketExpression(interval, timezone)} AS bucket,
             count(*)::int AS views,
             count(DISTINCT user_id)::int AS viewers
      FROM page_views
      WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
      GROUP BY 1
    `;
  }

  private activitySeriesQuery(
    table: 'page_history' | 'pages' | 'comments',
    scope: AnalyticsScope,
    range: AnalyticsRange,
    interval: AnalyticsInterval,
    timezone: string,
  ): RawBuilder<unknown> {
    const target = sql.raw(table);
    const timestamp = sql.raw(`${table}.created_at`);
    const unit = sql.raw(`'${interval}'`);
    // A page or a comment that was deleted in the meantime is not activity.
    const deleted =
      table === 'page_history'
        ? sql``
        : sql`AND ${sql.raw(table)}.deleted_at IS NULL`;

    return sql<{ bucket: string; value: number }>`
      SELECT to_char(date_trunc(${unit}, ${timestamp} AT TIME ZONE ${timezone}), 'YYYY-MM-DD') AS bucket,
             count(*)::int AS value
      FROM ${target}
      WHERE ${this.scopeWhere(table, scope, range.start, range.end)}
        ${deleted}
      GROUP BY 1
    `;
  }

  private async viewSeries(
    scope: AnalyticsScope,
    range: AnalyticsRange,
    interval: AnalyticsInterval,
    timezone: string,
  ): Promise<ViewSeriesPoint[]> {
    const rows = await this.rows<{ bucket: string; views: number; viewers: number }>(
      this.viewSeriesQuery(scope, range, interval, timezone),
    );

    return fillBuckets<ViewSeriesPoint>(
      range.buckets,
      rows.map((row) => ({
        bucket: row.bucket,
        views: toCount(row.views),
        viewers: toCount(row.viewers),
      })),
      () => ({ views: 0, viewers: 0 }),
    );
  }

  private async activitySeries(
    scope: AnalyticsScope,
    range: AnalyticsRange,
    window: ReportWindow,
  ): Promise<ActivitySeriesPoint[]> {
    const interval = window.period.interval;
    const timezone = window.databaseTimeZone;
    const [views, edits, created, comments] = await Promise.all([
      this.rows<{ bucket: string; views: number; viewers: number }>(
        this.viewSeriesQuery(scope, range, interval, timezone),
      ),
      this.rows<{ bucket: string; value: number }>(
        this.activitySeriesQuery(
          'page_history',
          scope,
          range,
          interval,
          timezone,
        ),
      ),
      this.rows<{ bucket: string; value: number }>(
        this.activitySeriesQuery('pages', scope, range, interval, timezone),
      ),
      this.rows<{ bucket: string; value: number }>(
        this.activitySeriesQuery('comments', scope, range, interval, timezone),
      ),
    ]);

    const viewBuckets = new Map(views.map((row) => [row.bucket, row]));
    const editBuckets = new Map(edits.map((row) => [row.bucket, row.value]));
    const createdBuckets = new Map(
      created.map((row) => [row.bucket, row.value]),
    );
    const commentBuckets = new Map(
      comments.map((row) => [row.bucket, row.value]),
    );

    return fillBuckets<ActivitySeriesPoint>(
      range.buckets,
      range.buckets.map((bucket) => ({
        bucket,
        views: toCount(viewBuckets.get(bucket)?.views),
        viewers: toCount(viewBuckets.get(bucket)?.viewers),
        edits: toCount(editBuckets.get(bucket)),
        pagesCreated: toCount(createdBuckets.get(bucket)),
        comments: toCount(commentBuckets.get(bucket)),
      })),
      () => ({ views: 0, viewers: 0, edits: 0, pagesCreated: 0, comments: 0 }),
    );
  }

  private async heatmap(
    scope: AnalyticsScope,
    range: AnalyticsRange,
    timezone: string,
  ): Promise<HeatmapCell[]> {
    const rows = await this.rows<{
      weekday: number;
      hour: number;
      views: number;
    }>(sql`
      SELECT (extract(isodow FROM created_at AT TIME ZONE ${timezone})::int - 1) AS weekday,
             extract(hour FROM created_at AT TIME ZONE ${timezone})::int AS hour,
             count(*)::int AS views
      FROM page_views
      WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
      GROUP BY 1, 2
    `);

    return rows.map((row) => ({
      weekday: toCount(row.weekday),
      hour: toCount(row.hour),
      views: toCount(row.views),
    }));
  }

  /* ------------------------------------------------------------- rankings */

  private async topPages(scope: AnalyticsScope, range: AnalyticsRange) {
    const rows = await this.rows<Row>(sql`
      SELECT pages.id,
             pages.slug_id AS "slugId",
             pages.title,
             pages.icon,
             pages.is_base AS "isBase",
             pages.space_id AS "spaceId",
             spaces.name AS "spaceName",
             spaces.slug AS "spaceSlug",
             pages.created_at AS "createdAt",
             pages.updated_at AS "updatedAt",
             count(page_views.*)::int AS views,
             count(DISTINCT page_views.user_id)::int AS viewers
      FROM page_views
      INNER JOIN pages ON pages.id = page_views.page_id
      LEFT JOIN spaces ON spaces.id = pages.space_id
      WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
        AND pages.deleted_at IS NULL
      GROUP BY pages.id, spaces.id
      ORDER BY views DESC, pages.title ASC
      LIMIT ${RANKING_LIMIT}
    `);

    return rows.map((row) => ({
      page: analyticsPage(row),
      views: toCount(row.views),
      viewers: toCount(row.viewers),
    }));
  }

  private async topSpaces(scope: AnalyticsScope, range: AnalyticsRange) {
    const rows = await this.rows<Row>(sql`
      SELECT spaces.id,
             spaces.name,
             spaces.slug,
             spaces.logo,
             spaces.is_personal AS "isPersonal",
             spaces.archived_at AS "archivedAt",
             count(page_views.*)::int AS views,
             count(DISTINCT page_views.user_id)::int AS viewers
      FROM page_views
      INNER JOIN spaces ON spaces.id = page_views.space_id
      WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
      GROUP BY spaces.id
      ORDER BY views DESC, spaces.name ASC
      LIMIT ${RANKING_LIMIT}
    `);

    return rows.map((row) => ({
      space: analyticsSpace(row),
      canAccessSpace: false,
      views: toCount(row.views),
      viewers: toCount(row.viewers),
    }));
  }

  private async topViewers(scope: AnalyticsScope, range: AnalyticsRange) {
    const rows = await this.rows<Row>(sql`
      SELECT users.id,
             users.name,
             users.email,
             users.avatar_url AS "avatarUrl",
             (users.deleted_at IS NOT NULL) AS deleted,
             count(page_views.*)::int AS views,
             count(DISTINCT page_views.page_id)::int AS pages
      FROM page_views
      INNER JOIN users ON users.id = page_views.user_id
      WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
      GROUP BY users.id
      ORDER BY views DESC, users.name ASC
      LIMIT ${RANKING_LIMIT}
    `);

    return rows.map((row) => ({
      user: analyticsUser(row),
      views: toCount(row.views),
      pages: toCount(row.pages),
    }));
  }

  private async topContributors(scope: AnalyticsScope, range: AnalyticsRange) {
    const rows = await this.rows<Row>(sql`
      SELECT users.id,
             users.name,
             users.email,
             users.avatar_url AS "avatarUrl",
             (users.deleted_at IS NOT NULL) AS deleted,
             count(page_history.*)::int AS edits,
             count(DISTINCT page_history.page_id)::int AS pages
      FROM page_history
      INNER JOIN users ON users.id = page_history.last_updated_by_id
      WHERE ${this.scopeWhere('page_history', scope, range.start, range.end)}
      GROUP BY users.id
      ORDER BY edits DESC, users.name ASC
      LIMIT ${RANKING_LIMIT}
    `);

    return rows.map((row) => ({
      user: analyticsUser(row),
      edits: toCount(row.edits),
      pages: toCount(row.pages),
    }));
  }

  private async memberCount(scope: AnalyticsScope): Promise<number> {
    const { rows } = await sql<{ members: number }>`
      SELECT count(DISTINCT users.id)::int AS members
      FROM users
      WHERE users.workspace_id = ${scope.workspaceId}
        AND users.deleted_at IS NULL
        AND users.deactivated_at IS NULL
        ${
          scope.spaceId
            ? sql`AND users.id IN (${this.spaceMemberUserIds(scope.spaceId)})`
            : sql``
        }
    `.execute(this.db);

    return toCount(rows[0]?.members);
  }

  /** Space members, including the users of the groups that were added. */
  private spaceMemberUserIds(spaceId: string): RawBuilder<unknown> {
    return sql`
      SELECT space_members.user_id
      FROM space_members
      WHERE space_members.space_id = ${spaceId}
        AND space_members.user_id IS NOT NULL
        AND space_members.deleted_at IS NULL
      UNION
      SELECT group_users.user_id
      FROM space_members
      INNER JOIN group_users ON group_users.group_id = space_members.group_id
      WHERE space_members.space_id = ${spaceId}
        AND space_members.group_id IS NOT NULL
        AND space_members.deleted_at IS NULL
    `;
  }

  /* -------------------------------------------------------------- reports */

  private async buildOverview(
    scope: AnalyticsScope,
    params: { days: 7 | 28 | 90 | 365 | 'all'; timezone: string; to?: string },
    actor: User,
    kind: ScopeKind,
  ): Promise<AnalyticsOverview> {
    const window = await this.window(scope, params);
    const { current, previous, period } = window;

    const [
      totals,
      previousTotals,
      series,
      previousSeries,
      heatmap,
      topPages,
      topSpaces,
      topViewers,
      topContributors,
      memberCount,
    ] = await Promise.all([
      this.activityTotals(scope, current),
      previous ? this.activityTotals(scope, previous) : Promise.resolve(null),
      this.activitySeries(scope, current, window),
      previous ? this.activitySeries(scope, previous, window) : Promise.resolve(null),
      this.heatmap(scope, current, window.databaseTimeZone),
      this.topPages(scope, current),
      kind === 'workspace' ? this.topSpaces(scope, current) : Promise.resolve([]),
      this.topViewers(scope, current),
      this.topContributors(scope, current),
      this.memberCount(scope),
    ]);

    const alignedPreviousSeries = previousSeries
      ? this.alignSeries(previousSeries, series.length, period.interval)
      : null;

    return {
      period,
      totals,
      previousTotals,
      series,
      previousSeries: alignedPreviousSeries,
      memberCount,
      heatmap,
      topPages,
      topSpaces: await this.withSpaceAccess(topSpaces, actor),
      topViewers,
      topContributors,
    };
  }

  /**
   * The chart lines the previous period up with the current one by position, so
   * both series need the same number of points.
   */
  private alignSeries(
    series: ActivitySeriesPoint[],
    length: number,
    interval: AnalyticsInterval,
  ): ActivitySeriesPoint[] {
    if (series.length === length) return series;

    if (series.length > length) return series.slice(series.length - length);

    const step = interval === 'week' ? 7 : 1;
    const missing = length - series.length;
    const padding: ActivitySeriesPoint[] = [];
    let key = series[0]?.bucket ?? '';

    for (let index = 0; index < missing; index++) {
      key = shiftDayKey(key, -step);
      padding.push({
        bucket: key,
        views: 0,
        viewers: 0,
        edits: 0,
        pagesCreated: 0,
        comments: 0,
      });
    }

    return [...padding, ...series];
  }

  /** A private space the reader is not a member of must not become a link. */
  private async withSpaceAccess(
    rows: Pick<SpaceActivityRow, 'space' | 'canAccessSpace' | 'views' | 'viewers'>[],
    actor: User,
  ): Promise<Pick<SpaceActivityRow, 'space' | 'canAccessSpace' | 'views' | 'viewers'>[]> {
    if (rows.length === 0) return rows;

    if (isWorkspaceAdmin(actor)) {
      return rows.map((row) => ({ ...row, canAccessSpace: true }));
    }

    const allowed = new Set(
      await this.spaceMemberRepo.getUserSpaceIds(actor.id),
    );

    return rows.map((row) => ({
      ...row,
      canAccessSpace: allowed.has(row.space.id),
    }));
  }

  private async pagesReport(
    scope: AnalyticsScope,
    params: { days: 7 | 28 | 90 | 365 | 'all'; timezone: string; to?: string },
  ): Promise<AnalyticsPages> {
    const window = await this.window(scope, params);
    const { current, period } = window;

    const rows = await this.rows<Row>(sql`
      WITH page_view_activity AS (
        SELECT page_id,
               count(*)::int AS views,
               count(DISTINCT user_id)::int AS viewers,
               max(created_at) AS last_viewed_at
        FROM page_views
        WHERE ${this.scopeWhere('page_views', scope, current.start, current.end)}
        GROUP BY page_id
      ),
      page_edit_activity AS (
        SELECT page_id, count(*)::int AS edits
        FROM page_history
        WHERE ${this.scopeWhere('page_history', scope, current.start, current.end)}
        GROUP BY page_id
      ),
      page_comment_activity AS (
        SELECT page_id, count(*)::int AS comments
        FROM comments
        WHERE ${this.scopeWhere('comments', scope, current.start, current.end)}
          AND deleted_at IS NULL
        GROUP BY page_id
      )
      SELECT pages.id,
             pages.slug_id AS "slugId",
             pages.title,
             pages.icon,
             pages.is_base AS "isBase",
             pages.space_id AS "spaceId",
             spaces.name AS "spaceName",
             spaces.slug AS "spaceSlug",
             pages.created_at AS "createdAt",
             pages.updated_at AS "updatedAt",
             coalesce(page_view_activity.views, 0)::int AS views,
             coalesce(page_view_activity.viewers, 0)::int AS viewers,
             coalesce(page_edit_activity.edits, 0)::int AS edits,
             coalesce(page_comment_activity.comments, 0)::int AS comments,
             page_view_activity.last_viewed_at AS "lastViewedAt"
      FROM pages
      LEFT JOIN spaces ON spaces.id = pages.space_id
      LEFT JOIN page_view_activity ON page_view_activity.page_id = pages.id
      LEFT JOIN page_edit_activity ON page_edit_activity.page_id = pages.id
      LEFT JOIN page_comment_activity ON page_comment_activity.page_id = pages.id
      WHERE pages.workspace_id = ${scope.workspaceId}
        ${scope.spaceId ? sql`AND pages.space_id = ${scope.spaceId}` : sql``}
        ${scope.pageId ? sql`AND pages.id = ${scope.pageId}` : sql``}
        AND pages.deleted_at IS NULL
        AND (page_view_activity.views IS NOT NULL OR page_edit_activity.edits IS NOT NULL)
      ORDER BY views DESC, edits DESC, pages.title ASC
      LIMIT ${PAGE_REPORT_LIMIT}
    `);

    const items: PageActivityRow[] = rows.map((row) => ({
      page: analyticsPage(row),
      views: toCount(row.views),
      viewers: toCount(row.viewers),
      lastViewedAt: toIso(row.lastViewedAt),
      edits: toCount(row.edits),
      comments: toCount(row.comments),
    }));

    return { period, items };
  }

  private async spacesReport(
    scope: AnalyticsScope,
    params: { days: 7 | 28 | 90 | 365 | 'all'; timezone: string; to?: string },
    actor: User,
  ): Promise<AnalyticsSpaces> {
    const window = await this.window(scope, params);
    const { current, period } = window;

    const rows = await this.rows<Row>(sql`
      WITH space_view_activity AS (
        SELECT space_id,
               count(*)::int AS views,
               count(DISTINCT user_id)::int AS viewers,
               count(DISTINCT page_id)::int AS pages_viewed,
               max(created_at) AS last_viewed_at
        FROM page_views
        WHERE ${this.scopeWhere('page_views', scope, current.start, current.end)}
        GROUP BY space_id
      ),
      space_edit_activity AS (
        SELECT space_id,
               count(*)::int AS edits,
               count(DISTINCT last_updated_by_id)::int AS contributors
        FROM page_history
        WHERE ${this.scopeWhere('page_history', scope, current.start, current.end)}
        GROUP BY space_id
      ),
      space_created_activity AS (
        SELECT space_id, count(*)::int AS pages_created
        FROM pages
        WHERE ${this.scopeWhere('pages', scope, current.start, current.end)}
          AND deleted_at IS NULL
        GROUP BY space_id
      ),
      space_comment_activity AS (
        SELECT space_id, count(*)::int AS comments
        FROM comments
        WHERE ${this.scopeWhere('comments', scope, current.start, current.end)}
          AND deleted_at IS NULL
        GROUP BY space_id
      )
      SELECT spaces.id,
             spaces.name,
             spaces.slug,
             spaces.logo,
             spaces.is_personal AS "isPersonal",
             spaces.archived_at AS "archivedAt",
             coalesce(space_view_activity.views, 0)::int AS views,
             coalesce(space_view_activity.viewers, 0)::int AS viewers,
             coalesce(space_view_activity.pages_viewed, 0)::int AS "pagesViewed",
             space_view_activity.last_viewed_at AS "lastViewedAt",
             coalesce(space_edit_activity.edits, 0)::int AS edits,
             coalesce(space_edit_activity.contributors, 0)::int AS contributors,
             coalesce(space_created_activity.pages_created, 0)::int AS "pagesCreated",
             coalesce(space_comment_activity.comments, 0)::int AS comments
      FROM spaces
      LEFT JOIN space_view_activity ON space_view_activity.space_id = spaces.id
      LEFT JOIN space_edit_activity ON space_edit_activity.space_id = spaces.id
      LEFT JOIN space_created_activity ON space_created_activity.space_id = spaces.id
      LEFT JOIN space_comment_activity ON space_comment_activity.space_id = spaces.id
      WHERE spaces.workspace_id = ${scope.workspaceId}
        AND spaces.deleted_at IS NULL
      ORDER BY views DESC, edits DESC, spaces.name ASC
    `);

    const accessible = isWorkspaceAdmin(actor)
      ? null
      : new Set(await this.spaceMemberRepo.getUserSpaceIds(actor.id));

    const items: SpaceActivityRow[] = rows.map((row) => ({
      space: analyticsSpace(row),
      canAccessSpace:
        accessible === null || accessible.has(row.id as string),
      views: toCount(row.views),
      viewers: toCount(row.viewers),
      pagesViewed: toCount(row.pagesViewed),
      lastViewedAt: toIso(row.lastViewedAt),
      edits: toCount(row.edits),
      contributors: toCount(row.contributors),
      pagesCreated: toCount(row.pagesCreated),
      comments: toCount(row.comments),
    }));

    return { period, items };
  }

  /**
   * Members with their activity. Members without any activity stay in the list
   * so an admin can tell an idle teammate from a busy one.
   */
  private memberCtes(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): RawBuilder<unknown> {
    return sql`
      member_base AS (
        SELECT users.id,
               users.name,
               users.email,
               users.avatar_url AS "avatarUrl",
               users.role
        FROM users
        WHERE users.workspace_id = ${scope.workspaceId}
          AND users.deleted_at IS NULL
          AND users.deactivated_at IS NULL
          ${
            scope.spaceId
              ? sql`AND users.id IN (${this.spaceMemberUserIds(scope.spaceId)})`
              : sql``
          }
      ),
      member_views AS (
        SELECT user_id,
               count(*)::int AS views,
               count(DISTINCT page_id)::int AS pages_viewed,
               max(created_at) AS last_viewed_at
        FROM page_views
        WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
        GROUP BY user_id
      ),
      member_edits AS (
        SELECT last_updated_by_id AS user_id,
               count(*)::int AS edits,
               count(DISTINCT page_id)::int AS pages_edited,
               max(created_at) AS last_edited_at
        FROM page_history
        WHERE ${this.scopeWhere('page_history', scope, range.start, range.end)}
          AND last_updated_by_id IS NOT NULL
        GROUP BY last_updated_by_id
      ),
      member_created AS (
        SELECT creator_id AS user_id,
               count(*)::int AS pages_created,
               max(created_at) AS last_created_at
        FROM pages
        WHERE ${this.scopeWhere('pages', scope, range.start, range.end)}
          AND deleted_at IS NULL AND creator_id IS NOT NULL
        GROUP BY creator_id
      ),
      member_comments AS (
        SELECT creator_id AS user_id,
               count(*)::int AS comments,
               max(created_at) AS last_commented_at
        FROM comments
        WHERE ${this.scopeWhere('comments', scope, range.start, range.end)}
          AND deleted_at IS NULL AND creator_id IS NOT NULL
        GROUP BY creator_id
      ),
      member_activity AS (
        SELECT member_base.id,
               member_base.name,
               member_base.email,
               member_base."avatarUrl",
               member_base.role,
               coalesce(member_views.views, 0)::int AS views,
               coalesce(member_views.pages_viewed, 0)::int AS pages_viewed,
               coalesce(member_edits.edits, 0)::int AS edits,
               coalesce(member_edits.pages_edited, 0)::int AS pages_edited,
               coalesce(member_created.pages_created, 0)::int AS pages_created,
               coalesce(member_comments.comments, 0)::int AS comments,
               greatest(member_views.last_viewed_at,
                        member_edits.last_edited_at,
                        member_created.last_created_at,
                        member_comments.last_commented_at) AS last_active_at
        FROM member_base
        LEFT JOIN member_views ON member_views.user_id = member_base.id
        LEFT JOIN member_edits ON member_edits.user_id = member_base.id
        LEFT JOIN member_created ON member_created.user_id = member_base.id
        LEFT JOIN member_comments ON member_comments.user_id = member_base.id
      )
    `;
  }

  private memberFilter(
    params: { query?: string; status?: string },
  ): RawBuilder<unknown> {
    const status = params.status ?? 'all';
    const query = params.query?.trim();
    const pattern = query ? `%${query.replace(/[%_\\]/g, '\\$&')}%` : null;

    return sql`
      ${status === 'active' ? sql`AND last_active_at IS NOT NULL` : sql``}
      ${status === 'inactive' ? sql`AND last_active_at IS NULL` : sql``}
      ${
        pattern
          ? sql`AND (coalesce(name, '') ILIKE ${pattern} OR coalesce(email, '') ILIKE ${pattern})`
          : sql``
      }
    `;
  }

  private async membersReport(
    scope: AnalyticsScope,
    params: {
      days: 7 | 28 | 90 | 365 | 'all';
      timezone: string;
      to?: string;
      page?: number;
      limit?: number;
      query?: string;
      sort?: MemberSortKey;
      order?: 'asc' | 'desc';
      status?: 'all' | 'active' | 'inactive';
    },
  ): Promise<AnalyticsMembers> {
    const window = await this.window(scope, params);
    const { period, current } = window;

    const limit = params.limit ?? DEFAULT_MEMBER_LIMIT;
    const page = Math.max(1, params.page ?? 1);
    const offset = (page - 1) * limit;
    const ctes = this.memberCtes(scope, current);
    const filter = this.memberFilter(params);

    const [countRows, rows, members] = await Promise.all([
      this.rows<{ total: number; active: number }>(sql`
        WITH ${ctes}
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE last_active_at IS NOT NULL)::int AS active
        FROM member_activity
        WHERE true ${filter}
      `),
      this.rows<Row>(sql`
        WITH ${ctes}
        SELECT id,
               name,
               email,
               "avatarUrl",
               role,
               views,
               pages_viewed AS "pagesViewed",
               edits,
               pages_edited AS "pagesEdited",
               pages_created AS "pagesCreated",
               comments,
               last_active_at AS "lastActiveAt"
        FROM member_activity
        WHERE true ${filter}
        ORDER BY ${this.memberSort(params.sort, params.order)}
        LIMIT ${limit} OFFSET ${offset}
      `),
      this.memberCount(scope),
    ]);

    const items: MemberActivityRow[] = rows.map((row) => ({
      user: analyticsUser(row),
      role: (row.role as string | null) ?? null,
      views: toCount(row.views),
      pagesViewed: toCount(row.pagesViewed),
      edits: toCount(row.edits),
      pagesEdited: toCount(row.pagesEdited),
      pagesCreated: toCount(row.pagesCreated),
      comments: toCount(row.comments),
      lastActiveAt: toIso(row.lastActiveAt),
    }));

    return {
      period,
      items,
      total: toCount(countRows[0]?.total),
      memberCount: members,
      activeCount: toCount(countRows[0]?.active),
      page,
      limit,
    };
  }

  /** The sort column is chosen from this map, never from the request body. */
  private memberSort(
    sort: MemberSortKey = 'views',
    order: 'asc' | 'desc' = 'desc',
  ): RawBuilder<unknown> {
    const columns: Record<MemberSortKey, string> = {
      name: 'name',
      views: 'views',
      pagesViewed: 'pages_viewed',
      edits: 'edits',
      pagesCreated: 'pages_created',
      comments: 'comments',
      lastActiveAt: 'last_active_at',
    };
    const column = columns[sort] ?? columns.views;
    const direction = order === 'asc' ? 'asc' : 'desc';

    return sql`${sql.raw(column)} ${sql.raw(direction)} NULLS LAST, name ASC NULLS LAST, id ASC`;
  }

  private async searchTotals(
    scope: AnalyticsScope,
    range: AnalyticsRange,
  ): Promise<SearchTotals> {
    const { rows } = await sql<{
      searches: number;
      searchers: number;
      clicks: number;
      zeroResults: number;
    }>`
      SELECT count(*)::int AS searches,
             count(DISTINCT user_id)::int AS searchers,
             count(clicked_page_id)::int AS clicks,
             count(*) FILTER (WHERE result_count = 0)::int AS "zeroResults"
      FROM search_queries
      WHERE ${this.scopeWhere('search_queries', scope, range.start, range.end)}
    `.execute(this.db);

    return {
      searches: toCount(rows[0]?.searches),
      searchers: toCount(rows[0]?.searchers),
      clicks: toCount(rows[0]?.clicks),
      zeroResults: toCount(rows[0]?.zeroResults),
    };
  }

  private async searchSeries(
    scope: AnalyticsScope,
    range: AnalyticsRange,
    interval: AnalyticsInterval,
    timezone: string,
  ): Promise<{ bucket: string; searches: number }[]> {
    const rows = await this.rows<{ bucket: string; searches: number }>(sql`
      SELECT ${this.bucketExpression(interval, timezone)} AS bucket,
             count(*)::int AS searches
      FROM search_queries
      WHERE ${this.scopeWhere('search_queries', scope, range.start, range.end)}
      GROUP BY 1
    `);

    return fillBuckets<{ bucket: string; searches: number }>(
      range.buckets,
      rows.map((row) => ({
        bucket: row.bucket,
        searches: toCount(row.searches),
      })),
      () => ({ searches: 0 }),
    );
  }

  private async searchQueries(
    scope: AnalyticsScope,
    range: AnalyticsRange,
    onlyZeroResults: boolean,
    limit: number,
  ): Promise<SearchQueryRow[]> {
    const rows = await this.rows<Row>(sql`
      SELECT (array_agg(trim(query) ORDER BY created_at DESC))[1] AS query,
             count(*)::int AS searches,
             count(DISTINCT user_id)::int AS searchers,
             count(clicked_page_id)::int AS clicks,
             coalesce(avg(result_count), 0)::float AS "avgResults",
             count(*) FILTER (WHERE result_count = 0)::int AS "zeroResults",
             max(created_at) AS "lastSearchedAt"
      FROM search_queries
      WHERE ${this.scopeWhere('search_queries', scope, range.start, range.end)}
      GROUP BY lower(trim(query))
      ${onlyZeroResults ? sql`HAVING count(*) FILTER (WHERE result_count = 0) > 0` : sql``}
      ORDER BY ${onlyZeroResults ? sql.raw('"zeroResults" DESC, searches DESC') : sql.raw('searches DESC')}
      LIMIT ${limit}
    `);

    return rows.map((row) => ({
      query: (row.query as string) ?? '',
      searches: toCount(row.searches),
      searchers: toCount(row.searchers),
      clicks: toCount(row.clicks),
      avgResults: Math.round(toCount(row.avgResults) * 10) / 10,
      zeroResults: toCount(row.zeroResults),
      lastSearchedAt: toIso(row.lastSearchedAt) ?? new Date(0).toISOString(),
    }));
  }

  /* ---------------------------------------------------------- page detail */

  private async pageViewersPage(
    scope: AnalyticsScope,
    range: AnalyticsRange,
    limit: number,
    offset: number,
  ): Promise<PageViewers> {
    const rows = await this.rows<Row>(sql`
      SELECT users.id,
             users.name,
             users.email,
             users.avatar_url AS "avatarUrl",
             (users.deleted_at IS NOT NULL) AS deleted,
             count(page_views.*)::int AS views,
             max(page_views.created_at) AS "lastViewedAt"
      FROM page_views
      INNER JOIN users ON users.id = page_views.user_id
      WHERE ${this.scopeWhere('page_views', scope, range.start, range.end)}
      GROUP BY users.id
      ORDER BY views DESC, "lastViewedAt" DESC, users.id ASC
      LIMIT ${limit + 1} OFFSET ${offset}
    `);

    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map((row) => ({
      user: analyticsUser(row),
      views: toCount(row.views),
      lastViewedAt: toIso(row.lastViewedAt) ?? new Date(0).toISOString(),
    }));

    return {
      limit,
      items,
      nextCursor: hasMore ? encodeCursor(offset + limit) : null,
    };
  }

  async getPageAnalytics(
    dto: PageAnalyticsDto,
    user: User,
    workspace: Workspace,
  ): Promise<PageAnalytics> {
    const page = await this.requireVisiblePageAnalytics(dto, user, workspace);
    const scope: AnalyticsScope = {
      workspaceId: workspace.id,
      pageId: page.id,
    };
    const window = await this.window(scope, dto);

    const [totals, previousTotals, series, viewers] = await Promise.all([
      this.viewTotals(scope, window.current),
      window.previous ? this.viewTotals(scope, window.previous) : null,
      this.viewSeries(
        scope,
        window.current,
        window.period.interval,
        window.databaseTimeZone,
      ),
      this.pageViewersPage(scope, window.current, PAGE_VIEWER_LIMIT, 0),
    ]);

    return {
      period: window.period,
      totals,
      previousTotals,
      series,
      viewers,
    };
  }

  async getPageAnalyticsSummary(
    dto: PageAnalyticsSummaryDto,
    user: User,
    workspace: Workspace,
  ): Promise<{ viewers: number }> {
    const page = await this.requireVisiblePageAnalytics(dto, user, workspace);

    const { rows } = await sql<{ viewers: number }>`
      SELECT count(DISTINCT user_id)::int AS viewers
      FROM page_views
      WHERE page_views.workspace_id = ${workspace.id}
        AND page_views.page_id = ${page.id}
    `.execute(this.db);

    return { viewers: toCount(rows[0]?.viewers) };
  }

  async getPageViewers(
    dto: PageViewersDto,
    user: User,
    workspace: Workspace,
  ): Promise<PageViewers> {
    const page = await this.requireVisiblePageAnalytics(dto, user, workspace);
    const scope: AnalyticsScope = {
      workspaceId: workspace.id,
      pageId: page.id,
    };
    const window = await this.window(scope, dto);

    return this.pageViewersPage(
      scope,
      window.current,
      PAGE_VIEWER_LIMIT,
      decodeCursor(dto.cursor),
    );
  }

  /* --------------------------------------------------------------- scopes */

  async getSpaceOverview(
    dto: SpaceAnalyticsDto,
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsOverview> {
    this.ensureLicensed(workspace, Feature.ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    await this.ensureSpaceAdmin(user, workspace, dto.spaceId);

    return this.buildOverview(
      { workspaceId: workspace.id, spaceId: dto.spaceId },
      dto,
      user,
      'space',
    );
  }

  async getSpacePages(
    dto: SpaceAnalyticsDto,
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsPages> {
    this.ensureLicensed(workspace, Feature.ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    await this.ensureSpaceAdmin(user, workspace, dto.spaceId);

    return this.pagesReport(
      { workspaceId: workspace.id, spaceId: dto.spaceId },
      dto,
    );
  }

  async getSpaceMembers(
    dto: SpaceMembersDto,
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsMembers> {
    this.ensureLicensed(workspace, Feature.ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    await this.ensureSpaceAdmin(user, workspace, dto.spaceId);

    return this.membersReport(
      { workspaceId: workspace.id, spaceId: dto.spaceId },
      dto,
    );
  }

  async getWorkspaceOverview(
    dto: { days: 7 | 28 | 90 | 365 | 'all'; timezone: string; to?: string },
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsOverview> {
    this.ensureLicensed(workspace, Feature.WORKSPACE_ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    this.ensureWorkspaceAdmin(user, workspace);

    return this.buildOverview(this.workspaceScope(workspace), dto, user, 'workspace');
  }

  async getWorkspacePages(
    dto: { days: 7 | 28 | 90 | 365 | 'all'; timezone: string; to?: string },
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsPages> {
    this.ensureLicensed(workspace, Feature.WORKSPACE_ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    this.ensureWorkspaceAdmin(user, workspace);

    return this.pagesReport(this.workspaceScope(workspace), dto);
  }

  async getWorkspaceSpaces(
    dto: { days: 7 | 28 | 90 | 365 | 'all'; timezone: string; to?: string },
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsSpaces> {
    this.ensureLicensed(workspace, Feature.WORKSPACE_ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    this.ensureWorkspaceAdmin(user, workspace);

    return this.spacesReport(this.workspaceScope(workspace), dto, user);
  }

  async getWorkspaceMembers(
    dto: AnalyticsMembersDto,
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsMembers> {
    this.ensureLicensed(workspace, Feature.WORKSPACE_ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    this.ensureWorkspaceAdmin(user, workspace);

    return this.membersReport(this.workspaceScope(workspace), dto);
  }

  async getWorkspaceSearches(
    dto: { days: 7 | 28 | 90 | 365 | 'all'; timezone: string; to?: string },
    user: User,
    workspace: Workspace,
  ): Promise<AnalyticsSearches> {
    this.ensureLicensed(workspace, Feature.WORKSPACE_ANALYTICS);
    this.ensureAnalyticsEnabled(workspace);
    this.ensureWorkspaceAdmin(user, workspace);

    const scope = this.workspaceScope(workspace);
    const window = await this.window(scope, dto);
    const { current, previous, period } = window;

    const [
      totals,
      previousTotals,
      series,
      previousSeries,
      queries,
      zeroResultQueries,
    ] = await Promise.all([
      this.searchTotals(scope, current),
      previous ? this.searchTotals(scope, previous) : null,
      this.searchSeries(
        scope,
        current,
        period.interval,
        window.databaseTimeZone,
      ),
      previous
        ? this.searchSeries(
            scope,
            previous,
            period.interval,
            window.databaseTimeZone,
          )
        : null,
      this.searchQueries(scope, current, false, SEARCH_QUERY_LIMIT),
      this.searchQueries(scope, current, true, SEARCH_ZERO_RESULT_LIMIT),
    ]);

    return {
      period,
      // Reading the workspace report already requires an admin, who may see
      // what was searched for.
      permissions: { canViewSearchTerms: true },
      totals,
      previousTotals,
      series,
      previousSeries,
      queries,
      zeroResultQueries,
    };
  }

  /* -------------------------------------------------------------- tracking */

  /**
   * Records a search after the reader settles on a query, so the report can
   * show what people looked for and what found nothing.
   */
  async trackSearch(
    dto: SearchTrackingDto,
    user: User,
    workspace: Workspace,
  ): Promise<void> {
    if (
      !this.licenseCheckService.hasFeature(
        workspace.licenseKey,
        Feature.WORKSPACE_ANALYTICS,
        workspace.plan,
      )
    ) {
      return;
    }

    const settings = (workspace.settings ?? {}) as {
      analytics?: { disabled?: boolean };
    };
    if (settings.analytics?.disabled === true) return;

    const query = dto.query.trim();
    if (query.length < 2) return;

    let spaceId: string | null = null;
    if (dto.spaceId) {
      const space = await this.spaceRepo.findById(dto.spaceId, workspace.id);
      spaceId = space && !space.deletedAt ? space.id : null;
    }

    await this.db
      .insertInto('searchQueries')
      .values({
        workspaceId: workspace.id,
        userId: user.id,
        spaceId,
        query: query.slice(0, 200),
        resultCount: dto.resultCount,
        clickedPageId: dto.clickedPageId ?? null,
      })
      .execute();
  }
}
