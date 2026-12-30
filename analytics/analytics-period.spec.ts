import {
  dayKey,
  fillBuckets,
  resolveAnalyticsWindow,
  shiftDayKey,
  startOfDay,
  weekStart,
  zoneOffsetMs,
} from './analytics-period';

describe('analytics window', () => {
  const now = new Date('2026-03-10T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('covers the requested days including today', () => {
    const window = resolveAnalyticsWindow({ days: 7, timezone: 'UTC' });

    expect(window.period.from).toBe('2026-03-04T00:00:00.000Z');
    expect(window.period.to).toBe('2026-03-10T12:00:00.000Z');
    expect(window.current.buckets).toHaveLength(7);
    expect(window.current.buckets[0]).toBe('2026-03-04');
    expect(window.current.buckets[6]).toBe('2026-03-10');
  });

  it('places the comparison window right before the current one', () => {
    const window = resolveAnalyticsWindow({ days: 7, timezone: 'UTC' });

    expect(window.previous?.start.toISOString()).toBe(
      '2026-02-25T00:00:00.000Z',
    );
    expect(window.previous?.end.toISOString()).toBe(window.current.start.toISOString());
    expect(window.period.previousFrom).toBe('2026-02-25T00:00:00.000Z');
    expect(window.period.previousTo).toBe('2026-03-04T00:00:00.000Z');
  });

  it('splits a year into weeks so the chart stays readable', () => {
    const window = resolveAnalyticsWindow({ days: 365, timezone: 'UTC' });

    expect(window.period.interval).toBe('week');
    expect(window.current.buckets.length).toBeLessThan(60);
    expect(window.current.buckets[0]).toBe(weekStart(window.current.buckets[0]));
  });

  it('keeps daily buckets inside a quarter', () => {
    const window = resolveAnalyticsWindow({ days: 90, timezone: 'UTC' });

    expect(window.period.interval).toBe('day');
    expect(window.current.buckets).toHaveLength(90);
  });

  it('reads all time from the first activity', () => {
    const earliest = new Date('2025-01-05T08:30:00.000Z');
    const window = resolveAnalyticsWindow(
      { days: 'all', timezone: 'UTC' },
      earliest,
    );

    // A span this long is bucketed per week, so it starts on a Monday.
    expect(window.current.buckets[0]).toBe('2024-12-30');
    expect(window.period.interval).toBe('week');
    expect(window.period.previousFrom).toBeNull();
    expect(window.previous).toBeNull();
  });

  it('falls back to a month of buckets when there is no history', () => {
    const window = resolveAnalyticsWindow({ days: 'all', timezone: 'UTC' }, null);

    expect(window.current.buckets).toHaveLength(28);
  });

  it('counts days on the local calendar, not UTC', () => {
    // 2026-03-10T20:00Z is already the 11th in Kolkata.
    const window = resolveAnalyticsWindow({ days: 7, timezone: 'Asia/Kolkata' });

    expect(window.current.buckets[6]).toBe('2026-03-10');
    expect(window.period.timezone).toBe('Asia/Kolkata');
    expect(window.current.buckets[0]).toBe('2026-03-04');
  });

  it('starts a Tokyo day at the right instant', () => {
    const start = startOfDay('2026-03-10', 'Asia/Tokyo');

    expect(start.toISOString()).toBe('2026-03-09T15:00:00.000Z');
  });

  it('follows daylight saving when a day starts', () => {
    // Berlin springs forward on 2026-03-29.
    const before = startOfDay('2026-03-28', 'Europe/Berlin');
    const after = startOfDay('2026-03-29', 'Europe/Berlin');

    expect(before.toISOString()).toBe('2026-03-27T23:00:00.000Z');
    expect(after.toISOString()).toBe('2026-03-28T23:00:00.000Z');
    expect(zoneOffsetMs(new Date('2026-07-01T00:00:00Z'), 'Europe/Berlin')).toBe(
      2 * 3_600_000,
    );
  });

  it('pins the window end when the client passes one', () => {
    const window = resolveAnalyticsWindow({
      days: 7,
      timezone: 'UTC',
      to: '2026-02-10T09:00:00.000Z',
    });

    expect(window.period.to).toBe('2026-02-10T09:00:00.000Z');
    expect(window.current.buckets[6]).toBe('2026-02-10');
  });

  it('falls back to UTC for an unknown timezone', () => {
    const window = resolveAnalyticsWindow({
      days: 7,
      timezone: 'Mars/Olympus',
    });

    expect(window.period.timezone).toBe('UTC');
  });

  it('keys a day without timezone surprises', () => {
    expect(dayKey(new Date('2026-03-10T23:30:00.000Z'), 'UTC')).toBe('2026-03-10');
    expect(dayKey(new Date('2026-03-10T23:30:00.000Z'), 'Asia/Kolkata')).toBe(
      '2026-03-11',
    );
    expect(shiftDayKey('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftDayKey('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('fillBuckets', () => {
  it('fills quiet days with zeroes', () => {
    const points = fillBuckets(
      ['2026-03-01', '2026-03-02', '2026-03-03'],
      [{ bucket: '2026-03-02', views: 4 }],
      () => ({ views: 0 }),
    );

    expect(points).toEqual([
      { bucket: '2026-03-01', views: 0 },
      { bucket: '2026-03-02', views: 4 },
      { bucket: '2026-03-03', views: 0 },
    ]);
  });

  it('pads the comparison series to the same length as the current one', () => {
    const points = fillBuckets(
      ['2026-03-01', '2026-03-02', '2026-03-03'],
      [{ bucket: '2026-03-02', views: 2 }],
      () => ({ views: 0 }),
      5,
    );

    expect(points).toHaveLength(5);
    expect(points.map((point) => point.bucket)).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
      '2026-03-03',
    ]);
  });

  it('drops the oldest points when the previous period ran longer', () => {
    const points = fillBuckets(
      ['2026-03-01', '2026-03-02', '2026-03-03'],
      [{ bucket: '2026-03-02', views: 2 }],
      () => ({ views: 0 }),
      2,
    );

    expect(points).toHaveLength(2);
    expect(points[0].bucket).toBe('2026-03-02');
  });
});
