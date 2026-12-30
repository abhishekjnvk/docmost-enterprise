/**
 * Analytics report windows.
 *
 * Every report is computed inside a window that the server resolves from the
 * range the client picked (`days`) and the timezone it is reading the report
 * in. Buckets are local calendar days (or weeks) in that timezone, so a view at
 * 00:30 in Berlin counts on that Berlin day and not on the UTC one.
 */
const DAY_MS = 86_400_000;
/** Daily buckets stop being readable past a quarter, weekly takes over. */
const MAX_DAY_BUCKETS = 92;
/** "All time" falls back to this many days when a workspace has no history. */
const EMPTY_ALL_TIME_DAYS = 28;

export type AnalyticsDays = 7 | 28 | 90 | 365 | 'all';
export type AnalyticsInterval = 'day' | 'week';

export type AnalyticsPeriod = {
  days: AnalyticsDays;
  timezone: string;
  from: string;
  to: string;
  previousFrom: string | null;
  previousTo: string | null;
  interval: AnalyticsInterval;
};

export type AnalyticsRange = {
  start: Date;
  /** exclusive */
  end: Date;
  /** bucket keys in reading order, `YYYY-MM-DD` */
  buckets: string[];
};

export type AnalyticsWindow = {
  period: AnalyticsPeriod;
  current: AnalyticsRange;
  previous: AnalyticsRange | null;
};

function pad(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

export function normalizeTimeZone(timezone?: string | null): string {
  if (!timezone) return 'UTC';

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return timezone;
  } catch {
    return 'UTC';
  }
}

/** The local calendar day of an instant, as `YYYY-MM-DD`. */
export function dayKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '00';

  return `${value('year')}-${value('month')}-${value('day')}`;
}

/**
 * How far the local wall clock is ahead of UTC at an instant. Read back through
 * Intl so it follows the zone's own daylight saving rules.
 */
export function zoneOffsetMs(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);

  const wallClock = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour') % 24,
    value('minute'),
    value('second'),
  );

  return wallClock - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant a local calendar day starts. */
export function startOfDay(key: string, timezone: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  const wallClock = Date.UTC(year, month - 1, day, 0, 0, 0);

  // The offset depends on the instant we are looking for, so settle on it.
  let instant = wallClock;
  for (let attempt = 0; attempt < 3; attempt++) {
    const next = wallClock - zoneOffsetMs(new Date(instant), timezone);
    if (next === instant) break;
    instant = next;
  }

  return new Date(instant);
}

export function shiftDayKey(key: string, days: number): string {
  const [year, month, day] = key.split('-').map(Number);
  // Noon keeps the addition away from daylight saving edges.
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  date.setUTCDate(date.getUTCDate() + days);

  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(
    date.getUTCDate(),
  )}`;
}

function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);

  return Math.round(
    (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS,
  );
}

/** Monday of the week a day falls in, matching Postgres `date_trunc('week')`. */
export function weekStart(key: string): string {
  const [year, month, day] = key.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();

  return shiftDayKey(key, -((weekday + 6) % 7));
}

function bucketKeys(
  startKey: string,
  endKey: string,
  interval: AnalyticsInterval,
): string[] {
  const step = interval === 'week' ? 7 : 1;
  const keys: string[] = [];

  for (
    let key = interval === 'week' ? weekStart(startKey) : startKey;
    key <= endKey;
    key = shiftDayKey(key, step)
  ) {
    keys.push(key);
  }

  return keys;
}

function toDate(value?: string | Date | null): Date | null {
  if (!value) return null;

  const date = value instanceof Date ? value : new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

export type AnalyticsWindowParams = {
  days: AnalyticsDays;
  timezone?: string | null;
  /** Pins the end of the window, so paging through a report keeps its range. */
  to?: string | Date | null;
};

/**
 * Resolves the range a report reads, plus the equally long range before it that
 * the dashboard compares against.
 */
export function resolveAnalyticsWindow(
  params: AnalyticsWindowParams,
  earliest?: Date | null,
): AnalyticsWindow {
  const timezone = normalizeTimeZone(params.timezone);
  const end = toDate(params.to) ?? new Date();
  const endKey = dayKey(end, timezone);

  let startKey: string;
  if (params.days === 'all') {
    const first = toDate(earliest);
    startKey =
      first && first.getTime() < end.getTime()
        ? dayKey(first, timezone)
        : shiftDayKey(endKey, -(EMPTY_ALL_TIME_DAYS - 1));
    if (startKey > endKey) startKey = endKey;
  } else {
    startKey = shiftDayKey(endKey, -(params.days - 1));
  }

  const start = startOfDay(startKey, timezone);
  const interval: AnalyticsInterval =
    daysBetween(startKey, endKey) + 1 > MAX_DAY_BUCKETS ? 'week' : 'day';

  const current: AnalyticsRange = {
    start,
    end,
    buckets: bucketKeys(startKey, endKey, interval),
  };

  let previous: AnalyticsRange | null = null;
  if (params.days !== 'all') {
    const span = end.getTime() - start.getTime();
    const previousStart = new Date(start.getTime() - span);
    const previousStartKey = dayKey(previousStart, timezone);
    const previousEndKey = dayKey(new Date(start.getTime() - 1), timezone);

    previous = {
      start: startOfDay(previousStartKey, timezone),
      end: start,
      buckets: bucketKeys(previousStartKey, previousEndKey, interval),
    };
  }

  return {
    period: {
      days: params.days,
      timezone,
      from: current.start.toISOString(),
      to: current.end.toISOString(),
      previousFrom: previous ? previous.start.toISOString() : null,
      previousTo: previous ? previous.end.toISOString() : null,
      interval,
    },
    current,
    previous,
  };
}

/**
 * Puts a grouped result next to the window's buckets, so a quiet day is a zero
 * instead of a gap in the chart. The previous period is trimmed or padded to the
 * length of the current one, which is what the chart lines up against.
 */
export function fillBuckets<T extends Record<string, unknown>>(
  buckets: string[],
  rows: (T & { bucket: string })[],
  empty: () => Record<string, unknown>,
  alignTo = 0,
): (T & { bucket: string })[] {
  const byBucket = new Map<string, T & { bucket: string }>();
  for (const row of rows) byBucket.set(row.bucket, row);

  const points = buckets.map((bucket) => {
    const row = byBucket.get(bucket);
    return row
      ? { ...(row as object), bucket } as T & { bucket: string }
      : ({ bucket, ...empty() } as T & { bucket: string });
  });

  const target = alignTo > 0 ? alignTo : points.length;
  if (points.length === target) return points;

  if (points.length > target) return points.slice(points.length - target);

  const missing = target - points.length;
  const padding = Array.from({ length: missing }, (_, index) => ({
    bucket: points.length > 0
      ? shiftDayKey(points[0].bucket, -(missing - index))
      : '',
    ...empty(),
  })) as (T & { bucket: string })[];

  return [...padding, ...points];
}

export function toCount(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  return 0;
}

export function toIso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value as string);

  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
