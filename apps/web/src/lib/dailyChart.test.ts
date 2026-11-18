import { describe, it, expect } from 'vitest';

import { chartPeriodLabel, dailyAverageCaption, isoDayInTz } from './dailyChart';

describe('isoDayInTz', () => {
  it('rolls an evening UTC instant forward into the cafe\'s next day', () => {
    // 18:20Z is 00:05 the next day in Kathmandu (UTC+05:45) — the exact case
    // that made a UTC day key mark the wrong bar as today.
    expect(isoDayInTz('2026-09-15T18:20:00Z', 'Asia/Kathmandu')).toBe('2026-09-16');
  });

  it('keeps a midday instant on the same day', () => {
    expect(isoDayInTz('2026-09-15T06:00:00Z', 'Asia/Kathmandu')).toBe('2026-09-15');
  });

  it('falls back to the local calendar for an unknown zone rather than throwing', () => {
    expect(isoDayInTz('2026-09-15T06:00:00Z', 'Not/AZone')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('returns empty for an unparseable instant', () => {
    expect(isoDayInTz('nonsense', 'Asia/Kathmandu')).toBe('');
  });
});

describe('dailyAverageCaption', () => {
  it('names how many days the average covers', () => {
    // Today on Sep 27 charts Sep 1–27: 27 bars, today included (#32).
    expect(dailyAverageCaption(27)).toBe('over 27 days');
    expect(dailyAverageCaption(1)).toBe('over 1 day');
  });

  it('says so when there is nothing to average', () => {
    expect(dailyAverageCaption(0)).toBe('no days in this range');
  });
});

describe('chartPeriodLabel', () => {
  it('names the span the bars cover', () => {
    expect(chartPeriodLabel('2026-09-01', '2026-09-27')).toBe('Sep 1 – Sep 27');
    expect(chartPeriodLabel('2026-08-28', '2026-09-03')).toBe('Aug 28 – Sep 3');
  });

  it('is one date for a single bar', () => {
    expect(chartPeriodLabel('2026-10-01', '2026-10-01')).toBe('Oct 1');
  });

  it('adds years when the span crosses one', () => {
    expect(chartPeriodLabel('2026-12-29', '2027-01-04')).toBe('Dec 29, 2026 – Jan 4, 2027');
  });

  it('is empty with no bars', () => {
    expect(chartPeriodLabel(undefined, undefined)).toBe('');
  });
});
