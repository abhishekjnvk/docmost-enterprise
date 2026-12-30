import { randomUUID } from 'node:crypto';
import { CamelCasePlugin, Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import postgres = require('postgres');
import type { DbInterface } from '../../database/types/db.interface';
import { AnalyticsService } from './analytics.service';
import { resolveAnalyticsWindow } from './analytics-period';

const databaseUrl = process.env.TEST_DATABASE_URL;

const CLONED = [
  'workspaces',
  'users',
  'groups',
  'group_users',
  'spaces',
  'space_members',
  'pages',
  'page_views',
  'page_history',
  'comments',
  'search_queries',
];

/**
 * Runs the report SQL against a real PostgreSQL: a schema per run, with each
 * table cloned from the migrated one so the fixtures stay in step with the
 * migrations. Skipped unless TEST_DATABASE_URL points at a database.
 */
(databaseUrl ? describe : describe.skip)('analytics service against postgres', () => {
  let db: Kysely<DbInterface>;
  let service: AnalyticsService;
  const schema = `analytics_${randomUUID().replaceAll('-', '')}`;
  const workspaceId = randomUUID();
  const spaceId = randomUUID();
  const otherSpaceId = randomUUID();
  const alice = randomUUID();
  const bob = randomUUID();
  const pageA = randomUUID();
  const pageB = randomUUID();
  const pageC = randomUUID();

  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

  beforeAll(async () => {
    db = new Kysely<DbInterface>({
      dialect: new PostgresJSDialect({
        postgres: postgres(databaseUrl, {
          connection: { search_path: `${schema},public` },
          onnotice: () => {},
        }),
      }),
      plugins: [new CamelCasePlugin()],
    });

    await db.schema.createSchema(schema).execute();
    for (const table of CLONED) {
      await sql.raw(`CREATE TABLE ${schema}.${table} (LIKE public.${table} INCLUDING ALL)`).execute(db);
    }

    await db.insertInto('workspaces').values({ id: workspaceId, name: 'Analytics' }).execute();
    await db
      .insertInto('users')
      .values([
        { id: alice, workspaceId, email: 'alice@example.test', name: 'Alice', role: 'admin' },
        { id: bob, workspaceId, email: 'bob@example.test', name: 'Bob', role: 'member' },
      ])
      .execute();
    await db
      .insertInto('spaces')
      .values([
        { id: spaceId, workspaceId, slug: 'docs', name: 'Docs' },
        { id: otherSpaceId, workspaceId, slug: 'private', name: 'Private' },
      ])
      .execute();
    await db
      .insertInto('spaceMembers')
      .values([
        { spaceId, userId: alice, role: 'admin' },
        { spaceId, userId: bob, role: 'writer' },
      ])
      .execute();
    await db
      .insertInto('pages')
      .values([
        {
          id: pageA, workspaceId, spaceId, slugId: 'page-a', title: 'Page A',
          creatorId: alice, createdAt: daysAgo(3), updatedAt: daysAgo(1),
        },
        {
          id: pageB, workspaceId, spaceId, slugId: 'page-b', title: 'Page B',
          creatorId: bob, createdAt: daysAgo(40), updatedAt: daysAgo(2),
        },
        {
          id: pageC, workspaceId, spaceId: otherSpaceId, slugId: 'page-c', title: 'Page C',
          creatorId: alice, createdAt: daysAgo(60), updatedAt: daysAgo(60),
        },
      ])
      .execute();

    // 3 views of page A by two readers, 1 view of page B, and one old view.
    await db
      .insertInto('pageViews')
      .values([
        { workspaceId, spaceId, pageId: pageA, userId: alice, createdAt: daysAgo(2) },
        { workspaceId, spaceId, pageId: pageA, userId: alice, createdAt: daysAgo(1) },
        { workspaceId, spaceId, pageId: pageA, userId: bob, createdAt: daysAgo(1) },
        { workspaceId, spaceId, pageId: pageB, userId: bob, createdAt: daysAgo(2) },
        { workspaceId, spaceId: otherSpaceId, pageId: pageC, userId: alice, createdAt: daysAgo(200) },
      ])
      .execute();

    await db
      .insertInto('pageHistory')
      .values([
        { pageId: pageA, workspaceId, spaceId, lastUpdatedById: alice, createdAt: daysAgo(1) },
        { pageId: pageA, workspaceId, spaceId, lastUpdatedById: bob, createdAt: daysAgo(1) },
        { pageId: pageB, workspaceId, spaceId, lastUpdatedById: bob, createdAt: daysAgo(2) },
      ])
      .execute();

    await db
      .insertInto('comments')
      .values([
        { pageId: pageA, workspaceId, spaceId, creatorId: bob, createdAt: daysAgo(1) },
      ])
      .execute();

    await db
      .insertInto('searchQueries')
      .values([
        { workspaceId, userId: alice, spaceId, query: 'roadmap', resultCount: 4, createdAt: daysAgo(1) },
        { workspaceId, userId: bob, spaceId, query: 'Roadmap', resultCount: 0, createdAt: daysAgo(1) },
        { workspaceId, userId: bob, query: 'onboarding', resultCount: 0, createdAt: daysAgo(2) },
      ])
      .execute();

    service = new AnalyticsService(
      db as any,
      {
        findById: async () => ({
          id: pageA,
          workspaceId,
          spaceId,
          deletedAt: null,
        }),
      } as any,
      null as any,
      { getUserSpaceIds: async () => [spaceId] } as any,
      { validateCanViewAnalytics: async () => undefined } as any,
      null as any,
      { createForUser: () => ({ cannot: () => false }) } as any,
      { hasFeature: () => true } as any,
    );
  }, 60_000);

  afterAll(async () => {
    await db?.schema.dropSchema(schema).cascade().execute();
    await db?.destroy();
  });

  const period = { days: 28 as const, timezone: 'UTC' };
  const workspaceScope = { workspaceId };

  it('counts views, viewers and pages in the window', async () => {
    const window = resolveAnalyticsWindow(period);
    const totals = await (service as any).viewTotals(workspaceScope, window.current);

    expect(totals).toEqual({ views: 4, viewers: 2, pages: 2 });
  });

  it('adds edits, creations and comments to the activity totals', async () => {
    const window = resolveAnalyticsWindow(period);
    const totals = await (service as any).activityTotals(workspaceScope, window.current);

    expect(totals.views).toBe(4);
    expect(totals.edits).toBe(3);
    expect(totals.editors).toBe(2);
    expect(totals.pagesEdited).toBe(2);
    expect(totals.comments).toBe(1);
    expect(totals.pagesCreated).toBe(1); // page A only, the others are older
    expect(totals.activeMembers).toBe(2);
  });

  it('fills a point for every day in the window', async () => {
    const window = await (service as any).window(workspaceScope, period);
    const series = await (service as any).activitySeries(workspaceScope, window.current, window);

    expect(series).toHaveLength(28);
    expect(series.reduce((sum, point) => sum + point.views, 0)).toBe(4);
    expect(series.reduce((sum, point) => sum + point.edits, 0)).toBe(3);
    expect(series[27].bucket).toBe(series[series.length - 1].bucket);
  });

  it('reports heatmap cells in the reader timezone', async () => {
    const window = await (service as any).window(workspaceScope, {
      days: 7,
      timezone: 'Asia/Kolkata',
    });
    const cells = await (service as any).heatmap(workspaceScope, window.current, 'Asia/Kolkata');

    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell.weekday).toBeGreaterThanOrEqual(0);
      expect(cell.weekday).toBeLessThanOrEqual(6);
      expect(cell.hour).toBeGreaterThanOrEqual(0);
      expect(cell.hour).toBeLessThanOrEqual(23);
    }
  });

  it('ranks pages, spaces, viewers and contributors', async () => {
    const window = resolveAnalyticsWindow({ days: 365, timezone: 'UTC' });
    const [pages, spaces, viewers, contributors] = await Promise.all([
      (service as any).topPages(workspaceScope, window.current),
      (service as any).topSpaces(workspaceScope, window.current),
      (service as any).topViewers(workspaceScope, window.current),
      (service as any).topContributors(workspaceScope, window.current),
    ]);

    expect(pages[0].page.title).toBe('Page A');
    expect(pages[0].views).toBe(3);
    expect(spaces[0].space.name).toBe('Docs');
    expect(viewers[0].user.name).toBe('Alice');
    expect(viewers[0].views).toBe(3);
    expect(contributors[0].edits).toBe(2);
  });

  it('counts every view of a page a reader opened', async () => {
    const report = await (service as any).membersReport(workspaceScope, {
      ...period,
      days: 365,
    });
    const aliceRow = report.items.find((item) => item.user.name === 'Alice');

    expect(aliceRow).toMatchObject({ views: 3, pagesViewed: 2 });
  });

  it('lists page activity with views, edits and comments', async () => {
    const report = await (service as any).pagesReport(workspaceScope, period);

    expect(report.period.days).toBe(28);
    expect(report.items.map((item) => item.page.title)).toEqual(['Page A', 'Page B']);
    expect(report.items[0]).toMatchObject({ views: 3, viewers: 2, edits: 2, comments: 1 });
    expect(report.items[0].lastViewedAt).toBeTruthy();
  });

  it('scopes a report to one space', async () => {
    const report = await (service as any).pagesReport({ workspaceId, spaceId }, period);

    expect(report.items.map((item) => item.page.title)).toEqual(['Page A', 'Page B']);
    expect(report.items[0].page.spaceName).toBe('Docs');
  });

  it('lists every space with its own activity', async () => {
    const report = await (service as any).spacesReport(workspaceScope, { ...period, days: 365 }, {
      id: alice,
      role: 'member',
    });

    const docs = report.items.find((item) => item.space.id === spaceId);
    const priv = report.items.find((item) => item.space.id === otherSpaceId);
    expect(docs).toMatchObject({ views: 4, viewers: 2, edits: 3, contributors: 2, comments: 1 });
    expect(priv).toMatchObject({ views: 1, canAccessSpace: false });
    expect(docs.canAccessSpace).toBe(true);
  });

  it('keeps idle members in the member report', async () => {
    const report = await (service as any).membersReport(workspaceScope, period);

    expect(report.total).toBe(2);
    expect(report.memberCount).toBe(2);
    expect(report.activeCount).toBe(2);
    // The 200 day old view of the other space is outside the window.
    expect(report.items[0]).toMatchObject({
      user: { name: 'Alice' },
      views: 2,
      pagesViewed: 1,
      edits: 1,
    });
    expect(report.items[0].lastActiveAt).toBeTruthy();
  });

  it('sorts and filters members', async () => {
    const byName = await (service as any).membersReport(workspaceScope, {
      ...period,
      sort: 'name',
      order: 'asc',
    });
    expect(byName.items.map((item) => item.user.name)).toEqual(['Alice', 'Bob']);

    const inactive = await (service as any).membersReport(workspaceScope, {
      ...period,
      status: 'inactive',
    });
    expect(inactive.total).toBe(0);

    const searched = await (service as any).membersReport(workspaceScope, {
      ...period,
      query: 'bob',
    });
    expect(searched.items.map((item) => item.user.name)).toEqual(['Bob']);
  });

  it('groups searches by query, case insensitively', async () => {
    const window = resolveAnalyticsWindow(period);
    const totals = await (service as any).searchTotals(workspaceScope, window.current);
    const queries = await (service as any).searchQueries(workspaceScope, window.current, false, 20);
    const zero = await (service as any).searchQueries(workspaceScope, window.current, true, 10);
    const series = await (service as any).searchSeries(
      workspaceScope,
      window.current,
      'day',
      'UTC',
    );

    expect(totals).toEqual({ searches: 3, searchers: 2, clicks: 0, zeroResults: 2 });
    expect(queries[0]).toMatchObject({ query: 'Roadmap', searches: 2, searchers: 2, zeroResults: 1 });
    expect(zero.map((row) => row.query)).toEqual(['Roadmap', 'onboarding']);
    expect(series.reduce((sum, point) => sum + point.searches, 0)).toBe(3);
  });

  it('pages through page viewers', async () => {
    const window = resolveAnalyticsWindow({ days: 28, timezone: 'UTC' });
    const page = await (service as any).pageViewersPage(
      { workspaceId, pageId: pageA },
      window.current,
      1,
      0,
    );

    expect(page.items).toHaveLength(1);
    expect(page.items[0].user.name).toBe('Alice');
    expect(page.nextCursor).toBeTruthy();

    const next = await (service as any).pageViewersPage(
      { workspaceId, pageId: pageA },
      window.current,
      1,
      1,
    );
    expect(next.items[0].user.name).toBe('Bob');
    expect(next.nextCursor).toBeNull();
  });

  it('reports one page with its own viewers', async () => {
    const report = await (service as any).getPageAnalytics(
      { pageId: pageA, days: 28, timezone: 'UTC' },
      { id: alice, role: 'admin' },
      { id: workspaceId, settings: {} },
    );

    expect(report.totals).toEqual({ views: 3, viewers: 2, pages: 1 });
    expect(report.series).toHaveLength(28);
    expect(report.series.reduce((sum, point) => sum + point.views, 0)).toBe(3);
    expect(report.viewers.items.map((item) => item.user.name)).toEqual([
      'Alice',
      'Bob',
    ]);
    expect(report.period.previousFrom).toBeTruthy();
  });

  it('lists the viewers of one page', async () => {
    const viewers = await (service as any).getPageViewers(
      { pageId: pageA, days: 28, timezone: 'UTC' },
      { id: alice, role: 'admin' },
      { id: workspaceId, settings: {} },
    );

    expect(viewers.limit).toBe(10);
    expect(viewers.items.map((item) => item.user.name)).toEqual([
      'Alice',
      'Bob',
    ]);
    expect(viewers.nextCursor).toBeNull();
  });

  it('buckets in a retired zone name the browser still sends', async () => {
    // Chrome on macOS reports Asia/Calcutta, which Postgres 18 no longer knows.
    const window = await (service as any).window(workspaceScope, {
      days: 7,
      timezone: 'Asia/Calcutta',
    });

    // The report keeps the reader's own zone name but buckets with a name
    // Postgres accepts.
    expect(window.period.timezone).toBe('Asia/Calcutta');
    expect(window.databaseTimeZone).not.toBe('Asia/Calcutta');

    const [totals, series, heatmap] = await Promise.all([
      (service as any).viewTotals(workspaceScope, window.current),
      (service as any).activitySeries(workspaceScope, window.current, window),
      (service as any).heatmap(
        workspaceScope,
        window.current,
        window.databaseTimeZone,
      ),
    ]);

    expect(totals.views).toBe(4);
    expect(series).toHaveLength(7);
    expect(series.reduce((sum, point) => sum + point.views, 0)).toBe(4);
    expect(heatmap.length).toBeGreaterThan(0);
  });

  it('gives a retired zone name and its replacement the same buckets', async () => {
    const legacy = await (service as any).window(workspaceScope, {
      days: 28,
      timezone: 'Asia/Calcutta',
    });
    const current = await (service as any).window(workspaceScope, {
      days: 28,
      timezone: 'Asia/Kolkata',
    });

    expect(current.period.timezone).toBe('Asia/Kolkata');
    expect(current.databaseTimeZone).toBe('Asia/Kolkata');
    expect(legacy.current.buckets).toEqual(current.current.buckets);
    expect(legacy.period.from).toBe(current.period.from);
  });

  it('maps other retired names and falls back to UTC for an unknown one', async () => {
    const kiev = await (service as any).window(workspaceScope, {
      days: 7,
      timezone: 'Europe/Kiev',
    });
    const unknown = await (service as any).window(workspaceScope, {
      days: 7,
      timezone: 'Mars/Olympus',
    });

    expect(kiev.databaseTimeZone).not.toBe('Europe/Kiev');
    expect(kiev.period.timezone).toBe('Europe/Kiev');
    expect(unknown.period.timezone).toBe('UTC');
    expect(unknown.databaseTimeZone).toBe('UTC');
  });

  it('reports the workspace dashboard in a retired zone name', async () => {
    const overview = await (service as any).getWorkspaceOverview(
      { days: 28, timezone: 'Asia/Calcutta' },
      { id: alice, role: 'admin' },
      { id: workspaceId, settings: {}, licenseKey: undefined, plan: 'free' },
    );

    expect(overview.period.timezone).toBe('Asia/Calcutta');
    expect(overview.totals.views).toBe(4);
    expect(overview.series).toHaveLength(28);
    expect(overview.heatmap.length).toBeGreaterThan(0);
  });

  it('finds the earliest activity for all time reports', async () => {
    const first = await (service as any).earliestActivity(workspaceScope);
    expect(first).toBeInstanceOf(Date);
    expect(first.getTime()).toBeLessThan(Date.now() - 100 * 86_400_000);
  });
});
