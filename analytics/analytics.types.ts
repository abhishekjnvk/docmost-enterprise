import type { AnalyticsDays, AnalyticsPeriod } from './analytics-period';

export type { AnalyticsDays, AnalyticsPeriod } from './analytics-period';

export type AnalyticsUser = {
  id: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
  deleted: boolean;
};

export type AnalyticsPage = {
  id: string;
  slugId: string;
  title: string | null;
  icon: string | null;
  isBase: boolean;
  spaceId: string;
  spaceName: string | null;
  spaceSlug: string;
  createdAt: string;
  updatedAt: string;
};

export type AnalyticsSpace = {
  id: string;
  name: string | null;
  slug: string;
  logo: string | null;
  isPersonal: boolean;
  archivedAt: string | null;
};

export type ViewTotals = {
  views: number;
  viewers: number;
  pages: number;
};

export type ActivityTotals = ViewTotals & {
  edits: number;
  editors: number;
  pagesEdited: number;
  pagesCreated: number;
  comments: number;
  activeMembers: number;
};

export type ViewSeriesPoint = {
  bucket: string;
  views: number;
  viewers: number;
};

export type ActivitySeriesPoint = ViewSeriesPoint & {
  edits: number;
  pagesCreated: number;
  comments: number;
};

export type HeatmapCell = {
  /** 0 = monday, matching the calendar strip the client draws. */
  weekday: number;
  hour: number;
  views: number;
};

export type PageViewerRow = {
  user: AnalyticsUser;
  views: number;
  lastViewedAt: string;
};

export type PageViewers = {
  limit: number;
  items: PageViewerRow[];
  nextCursor: string | null;
};

export type PageAnalytics = {
  period: AnalyticsPeriod;
  totals: ViewTotals;
  previousTotals: ViewTotals | null;
  series: ViewSeriesPoint[];
  viewers: PageViewers;
};

export type AnalyticsOverview = {
  period: AnalyticsPeriod;
  totals: ActivityTotals;
  previousTotals: ActivityTotals | null;
  series: ActivitySeriesPoint[];
  previousSeries: ActivitySeriesPoint[] | null;
  memberCount: number | null;
  heatmap: HeatmapCell[];
  topPages: { page: AnalyticsPage; views: number; viewers: number }[];
  topSpaces: Pick<
    SpaceActivityRow,
    'space' | 'canAccessSpace' | 'views' | 'viewers'
  >[];
  topViewers: { user: AnalyticsUser; views: number; pages: number }[];
  topContributors: { user: AnalyticsUser; edits: number; pages: number }[];
};

export type PageActivityRow = {
  page: AnalyticsPage;
  views: number;
  viewers: number;
  lastViewedAt: string | null;
  edits: number;
  comments: number;
};

export type AnalyticsPages = {
  period: AnalyticsPeriod;
  items: PageActivityRow[];
};

export type SpaceActivityRow = {
  space: AnalyticsSpace;
  canAccessSpace: boolean;
  views: number;
  viewers: number;
  pagesViewed: number;
  lastViewedAt: string | null;
  edits: number;
  contributors: number;
  pagesCreated: number;
  comments: number;
};

export type AnalyticsSpaces = {
  period: AnalyticsPeriod;
  items: SpaceActivityRow[];
};

export const MEMBER_SORT_KEYS = [
  'name',
  'views',
  'pagesViewed',
  'edits',
  'pagesCreated',
  'comments',
  'lastActiveAt',
] as const;

export type MemberSortKey = (typeof MEMBER_SORT_KEYS)[number];

export const MEMBER_STATUSES = ['all', 'active', 'inactive'] as const;

export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export type MemberActivityRow = {
  user: AnalyticsUser;
  role: string | null;
  views: number;
  pagesViewed: number;
  edits: number;
  pagesEdited: number;
  pagesCreated: number;
  comments: number;
  lastActiveAt: string | null;
};

export type AnalyticsMembers = {
  period: AnalyticsPeriod;
  items: MemberActivityRow[];
  total: number;
  memberCount: number;
  activeCount: number;
  page: number;
  limit: number;
};

export type SearchTotals = {
  searches: number;
  searchers: number;
  clicks: number;
  zeroResults: number;
};

export type SearchQueryRow = {
  query: string;
  searches: number;
  searchers: number;
  clicks: number;
  avgResults: number;
  zeroResults: number;
  lastSearchedAt: string;
};

export type AnalyticsSearches = {
  period: AnalyticsPeriod;
  permissions: { canViewSearchTerms: boolean };
  totals: SearchTotals;
  previousTotals: SearchTotals | null;
  series: { bucket: string; searches: number }[];
  previousSeries: { bucket: string; searches: number }[] | null;
  queries: SearchQueryRow[];
  zeroResultQueries: SearchQueryRow[];
};
