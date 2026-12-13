import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserMock } from './helpers/browser-mock.js';
import { syncTracking } from '../src/background/sync.js';
import { dateKeysBetween } from '../src/shared/analytics.js';
import { shiftDateKey } from '../src/shared/dates.js';
import { weekStartKey } from '../src/shared/history.js';
import { retentionCutoffKey } from '../src/shared/retention.js';
import { getUsageForDate } from '../src/shared/storage/usage-repo.js';
import { HOUR_MS, splitIntoSegments, toLocalDateKey } from '../src/shared/time.js';

/**
 * Days are local days and hours are local clock hours. That is simple until the clocks change
 * or the time zone has an odd offset, so these tests run the same logic under real zones:
 *
 *   America/New_York  clocks go forward on 8 Mar 2026 (a 23-hour day) and back on 1 Nov
 *                     (a 25-hour day, in which the 01:00 hour happens twice)
 *   Asia/Kolkata      UTC+5:30, no daylight saving
 *   Pacific/Chatham   UTC+12:45 (+13:45 in summer), a quarter-hour offset
 *
 * The rule that matters most: no time is ever lost or counted twice, because everything is
 * measured in elapsed milliseconds and only labelled with the local day and hour.
 */

const originalZone = process.env.TZ;
const useZone = (zone) => {
  process.env.TZ = zone;
};
afterAll(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

const local = (...parts) => new Date(...parts).getTime();
const sumMs = (segments) => segments.reduce((sum, segment) => sum + segment.ms, 0);
const hoursOf = (segments) => {
  const hourly = new Array(24).fill(0);
  for (const { hour, ms } of segments) hourly[hour] += ms;
  return hourly;
};

describe('New York: the day clocks go forward (8 March 2026, 23 hours)', () => {
  beforeEach(() => useZone('America/New_York'));

  it('really is a 23-hour day in this zone', () => {
    expect((local(2026, 2, 9) - local(2026, 2, 8)) / HOUR_MS).toBe(23);
  });

  it('counts a whole active day as 23 hours, all on that day, with no 02:00 hour', () => {
    const segments = splitIntoSegments(local(2026, 2, 8), local(2026, 2, 9));
    expect(sumMs(segments)).toBe(23 * HOUR_MS);
    expect(new Set(segments.map((s) => s.dateKey))).toEqual(new Set(['2026-03-08']));
    const hourly = hoursOf(segments);
    expect(hourly[2]).toBe(0); // that hour does not exist today
    expect(hourly.filter((ms) => ms === HOUR_MS)).toHaveLength(23);
    expect(Math.max(...hourly)).toBe(HOUR_MS);
  });

  it('counts the real elapsed time across the gap, not the clock difference', () => {
    // 01:30 EST to 03:30 EDT is one hour of real time.
    const segments = splitIntoSegments(local(2026, 2, 8, 1, 30), local(2026, 2, 8, 3, 30));
    expect(sumMs(segments)).toBe(HOUR_MS);
    expect(segments.map((s) => [s.hour, s.ms])).toEqual([
      [1, 30 * 60_000],
      [3, 30 * 60_000],
    ]);
  });

  it('splits an interval across midnight into the night before and the day itself', () => {
    const segments = splitIntoSegments(local(2026, 2, 7, 23, 30), local(2026, 2, 8, 0, 30));
    expect(segments).toEqual([
      { dateKey: '2026-03-07', hour: 23, ms: 30 * 60_000 },
      { dateKey: '2026-03-08', hour: 0, ms: 30 * 60_000 },
    ]);
  });
});

describe('New York: the day clocks go back (1 November 2026, 25 hours)', () => {
  beforeEach(() => useZone('America/New_York'));

  it('really is a 25-hour day in this zone', () => {
    expect((local(2026, 10, 2) - local(2026, 10, 1)) / HOUR_MS).toBe(25);
  });

  it('counts a whole active day as 25 hours, all on that day', () => {
    const segments = splitIntoSegments(local(2026, 10, 1), local(2026, 10, 2));
    expect(sumMs(segments)).toBe(25 * HOUR_MS);
    expect(new Set(segments.map((s) => s.dateKey))).toEqual(new Set(['2026-11-01']));
  });

  it('merges the hour that happens twice into one bucket, which can hold two hours', () => {
    const hourly = hoursOf(splitIntoSegments(local(2026, 10, 1), local(2026, 10, 2)));
    expect(hourly[1]).toBe(2 * HOUR_MS); // 01:00 EDT and 01:00 EST
    expect(hourly.filter((ms) => ms === HOUR_MS)).toHaveLength(23);
    expect(hourly.reduce((a, b) => a + b, 0)).toBe(25 * HOUR_MS);
  });

  it('counts the elapsed time across the repeated hour once', () => {
    // 01:30 EDT to 01:30 EST: one real hour, all of it in the 01:00 bucket.
    const start = Date.UTC(2026, 10, 1, 5, 30); // 01:30 EDT
    const end = Date.UTC(2026, 10, 1, 6, 30); // 01:30 EST
    const segments = splitIntoSegments(start, end);
    expect(sumMs(segments)).toBe(HOUR_MS);
    expect(new Set(segments.map((s) => s.hour))).toEqual(new Set([1]));
  });

  it('keeps the night before and the day after on their own dates', () => {
    const segments = splitIntoSegments(local(2026, 10, 1, 23, 30), local(2026, 10, 2, 0, 30));
    expect(segments.map((s) => s.dateKey)).toEqual(['2026-11-01', '2026-11-02']);
    expect(sumMs(segments)).toBe(HOUR_MS);
  });
});

describe('odd offsets', () => {
  it.each(['Asia/Kolkata', 'Pacific/Chatham'])(
    '%s: splits at local midnight and local hours, not at UTC ones',
    (zone) => {
      useZone(zone); // the zone is set first, so the times below are read in it
      const segments = splitIntoSegments(local(2026, 5, 10, 23, 45), local(2026, 5, 11, 0, 15));
      expect(segments).toEqual([
        { dateKey: '2026-06-10', hour: 23, ms: 15 * 60_000 },
        { dateKey: '2026-06-11', hour: 0, ms: 15 * 60_000 },
      ]);
    },
  );

  it('Kolkata: the local date is the date on the wall clock, even when UTC is still the day before', () => {
    useZone('Asia/Kolkata');
    expect(toLocalDateKey(local(2026, 5, 11, 1, 0))).toBe('2026-06-11'); // 19:30 UTC on the 10th
  });

  it('Chatham: a quarter-hour offset still gives whole local hours', () => {
    useZone('Pacific/Chatham');
    const segments = splitIntoSegments(local(2026, 5, 11, 10, 0), local(2026, 5, 11, 12, 0));
    expect(segments.map((s) => [s.hour, s.ms])).toEqual([
      [10, HOUR_MS],
      [11, HOUR_MS],
    ]);
  });
});

describe.each(['America/New_York', 'Asia/Kolkata', 'Pacific/Chatham', 'Europe/London', 'UTC'])(
  '%s: invariants over many intervals',
  (zone) => {
    beforeEach(() => useZone(zone));

    it('every interval is split without losing or adding a millisecond', () => {
      let seed = 12345;
      const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
      // Start points around both clock changes of 2026, intervals up to two days long.
      const anchors = [
        Date.UTC(2026, 2, 8, 0),
        Date.UTC(2026, 2, 29, 0),
        Date.UTC(2026, 9, 25, 0),
        Date.UTC(2026, 10, 1, 0),
      ];
      for (let i = 0; i < 400; i += 1) {
        const start = anchors[i % anchors.length] + Math.floor(random() * 3 * 24 * HOUR_MS);
        const end = start + 1 + Math.floor(random() * 2 * 24 * HOUR_MS);
        const segments = splitIntoSegments(start, end);

        expect(sumMs(segments)).toBe(end - start);
        for (const segment of segments) {
          expect(segment.ms).toBeGreaterThan(0);
          expect(segment.ms).toBeLessThanOrEqual(HOUR_MS);
          expect(segment.hour).toBeGreaterThanOrEqual(0);
          expect(segment.hour).toBeLessThanOrEqual(23);
        }
        const keys = segments.map((s) => s.dateKey);
        expect(keys).toEqual([...keys].sort()); // days never go backwards
      }
    });
  },
);

describe('day arithmetic across clock changes', () => {
  beforeEach(() => useZone('America/New_York'));

  it('steps whole calendar days, never 23 or 25 hours', () => {
    expect(shiftDateKey('2026-03-07', 1)).toBe('2026-03-08');
    expect(shiftDateKey('2026-03-08', 1)).toBe('2026-03-09');
    expect(shiftDateKey('2026-03-09', -2)).toBe('2026-03-07');
    expect(shiftDateKey('2026-10-31', 1)).toBe('2026-11-01');
    expect(shiftDateKey('2026-11-01', 1)).toBe('2026-11-02');
    expect(shiftDateKey('2026-11-02', -1)).toBe('2026-11-01');
  });

  it('lists every date exactly once across the clock changes', () => {
    expect(dateKeysBetween('2026-03-06', '2026-03-10')).toEqual([
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
    ]);
    expect(dateKeysBetween('2026-10-30', '2026-11-03')).toEqual([
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
    ]);
  });

  it('keeps weeks and retention on whole days', () => {
    expect(weekStartKey('2026-03-08')).toBe('2026-03-02'); // a Sunday: the week began on Monday the 2nd
    expect(weekStartKey('2026-11-01')).toBe('2026-10-26');
    expect(retentionCutoffKey('2026-03-10', 7)).toBe('2026-03-04');
    expect(retentionCutoffKey('2026-11-05', 7)).toBe('2026-10-30');
  });

  it('names the date on the wall clock, not the UTC date', () => {
    // 23:30 on 1 November in New York is already 2 November in UTC.
    expect(toLocalDateKey(local(2026, 10, 1, 23, 30))).toBe('2026-11-01');
    expect(toLocalDateKey(Date.UTC(2026, 10, 2, 4, 30))).toBe('2026-11-01');
  });
});

describe('tracking through the real sync step', () => {
  let chromeMock;
  beforeEach(() => {
    useZone('America/New_York');
    ({ chrome: chromeMock } = createBrowserMock());
    vi.stubGlobal('chrome', chromeMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const day = async (key) => (await getUsageForDate(key)).domainMs['github.com'] ?? 0;
  const hour = async (key, h) => (await getUsageForDate(key)).hourlyMs[h];

  it('credits time that runs across midnight to the right two days', async () => {
    await syncTracking({ now: local(2026, 9, 31, 23, 59, 40) });
    await syncTracking({ now: local(2026, 10, 1, 0, 0, 10) }); // 30 s later
    expect(await day('2026-10-31')).toBe(20_000);
    expect(await day('2026-11-01')).toBe(10_000);
    expect(await hour('2026-10-31', 23)).toBe(20_000);
    expect(await hour('2026-11-01', 0)).toBe(10_000);
  });

  it('credits the real elapsed time across the repeated hour when the clock goes back', async () => {
    const before = Date.UTC(2026, 10, 1, 5, 59, 30); // 01:59:30 EDT
    await syncTracking({ now: before });
    await syncTracking({ now: before + 30_000 }); // 01:00:00 EST: the wall clock went back an hour
    await syncTracking({ now: before + 60_000 }); // 01:00:30 EST
    expect(await day('2026-11-01')).toBe(60_000); // exactly the 60 s that passed
    expect(await hour('2026-11-01', 1)).toBe(60_000);
  });

  it('credits the real elapsed time across the missing hour when the clock goes forward', async () => {
    const before = Date.UTC(2026, 2, 8, 6, 59, 30); // 01:59:30 EST
    await syncTracking({ now: before });
    await syncTracking({ now: before + 30_000 }); // 03:00:00 EDT: the wall clock jumped an hour
    await syncTracking({ now: before + 60_000 });
    expect(await day('2026-03-08')).toBe(60_000);
    expect(await hour('2026-03-08', 1)).toBe(30_000);
    expect(await hour('2026-03-08', 3)).toBe(30_000);
    expect(await hour('2026-03-08', 2)).toBe(0);
  });

  it('a full day of heartbeats on the 25-hour day adds up to 25 hours', async () => {
    const start = local(2026, 10, 1);
    for (let t = start; t <= local(2026, 10, 2); t += 30_000) await syncTracking({ now: t });
    // Every heartbeat is within the maximum gap, so nothing is dropped.
    const total = (await getUsageForDate('2026-11-01')).domainMs['github.com'];
    expect(total).toBe(25 * HOUR_MS);
    expect((await getUsageForDate('2026-11-01')).hourlyMs[1]).toBe(2 * HOUR_MS);
  });
});

describe('a time zone change while tracking (travel)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is not guessed at: the time is still credited exactly once', async () => {
    const { chrome: mock } = createBrowserMock();
    vi.stubGlobal('chrome', mock);

    useZone('America/New_York');
    const start = Date.UTC(2026, 5, 10, 3, 59, 30); // 23:59:30 on the 9th in New York
    await syncTracking({ now: start });
    useZone('Asia/Kolkata'); // the computer is now on another zone's clock
    await syncTracking({ now: start + 30_000 });

    const stored = await mock.storage.local.get(null);
    const credited = Object.entries(stored)
      .filter(([key]) => key.startsWith('usage:'))
      .reduce((sum, [, value]) => sum + (value.domainMs['github.com'] ?? 0), 0);
    // Which day it is filed under depends on the zone it was read in; the amount never does.
    expect(credited).toBe(30_000);
  });
});
