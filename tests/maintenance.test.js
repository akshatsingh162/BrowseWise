import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChromeMock } from './helpers/chrome-mock.js';
import {
  MAINTENANCE_KEY,
  MAX_AUTO_PRUNE_DAYS,
  runMaintenance,
} from '../src/background/maintenance.js';
import { DEFAULT_SETTINGS } from '../src/shared/storage/schema.js';
import { addUsage, listUsageDateKeys } from '../src/shared/storage/usage-repo.js';

const at = (month, dayOfMonth, hour = 12) => new Date(2026, month - 1, dayOfMonth, hour).getTime();
const record = (dateKey) => addUsage('github.com', [{ dateKey, hour: 9, ms: 60_000 }]);

async function setup({ retentionDays = 30, days = [] } = {}) {
  const chromeMock = createChromeMock({ settings: { ...DEFAULT_SETTINGS, retentionDays } });
  vi.stubGlobal('chrome', chromeMock);
  for (const dateKey of days) await record(dateKey);
  return chromeMock;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('runMaintenance', () => {
  it('deletes days older than the retention and keeps the rest', async () => {
    // Keeping 30 days on 30 Nov means 1 Nov is the oldest day that stays.
    await setup({ days: ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-15', '2026-11-30'] });

    expect(await runMaintenance({ now: at(11, 30) })).toEqual({
      ran: true,
      removedDays: 2,
      capped: false,
    });
    expect(await listUsageDateKeys()).toEqual(['2026-11-01', '2026-11-15', '2026-11-30']);
  });

  it('never deletes today, even with the shortest retention', async () => {
    await setup({ retentionDays: 7, days: ['2026-11-01', '2026-11-07'] });
    await runMaintenance({ now: at(11, 7) });
    expect(await listUsageDateKeys()).toEqual(['2026-11-01', '2026-11-07']);
  });

  it('deletes nothing when everything is within the retention', async () => {
    await setup({ days: ['2026-11-20', '2026-11-30'] });
    expect(await runMaintenance({ now: at(11, 30) })).toEqual({
      ran: true,
      removedDays: 0,
      capped: false,
    });
    expect(await listUsageDateKeys()).toHaveLength(2);
  });

  it('runs at most once a day', async () => {
    await setup({ days: ['2026-10-01', '2026-11-30'] });
    expect((await runMaintenance({ now: at(11, 30, 8) })).ran).toBe(true);

    await record('2026-09-01'); // an old day appears after the first run
    expect(await runMaintenance({ now: at(11, 30, 20) })).toEqual({
      ran: false,
      removedDays: 0,
      capped: false,
    });
    expect(await listUsageDateKeys()).toContain('2026-09-01');
  });

  it('runs again the next day', async () => {
    await setup({ days: ['2026-11-30'] });
    await runMaintenance({ now: at(11, 30) });
    await record('2026-09-01');

    expect(await runMaintenance({ now: at(12, 1) })).toEqual({
      ran: true,
      removedDays: 1,
      capped: false,
    });
  });

  it('runs again when forced, even on the same day', async () => {
    await setup({ days: ['2026-11-30'] });
    await runMaintenance({ now: at(11, 30) });
    await record('2026-09-01');

    expect(await runMaintenance({ now: at(11, 30), force: true })).toEqual({
      ran: true,
      removedDays: 1,
      capped: false,
    });
  });

  it('records the day it ran', async () => {
    const chromeMock = await setup();
    await runMaintenance({ now: at(11, 30) });
    const stored = await chromeMock.storage.local.get(MAINTENANCE_KEY);
    expect(stored[MAINTENANCE_KEY]).toEqual({ lastRunDate: '2026-11-30' });
  });

  it('follows a changed retention setting when forced', async () => {
    const chromeMock = await setup({ retentionDays: 365, days: ['2026-08-01', '2026-11-30'] });
    expect((await runMaintenance({ now: at(11, 30) })).removedDays).toBe(0);

    await chromeMock.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, retentionDays: 30 },
    });
    expect(await runMaintenance({ now: at(11, 30), force: true })).toEqual({
      ran: true,
      removedDays: 1,
      capped: false,
    });
    expect(await listUsageDateKeys()).toEqual(['2026-11-30']);
  });

  it('leaves goals, categories and settings alone', async () => {
    const chromeMock = await setup({ days: ['2026-01-01', '2026-11-30'] });
    await chromeMock.storage.local.set({
      goals: { dailyGoalMs: 3_600_000, siteLimits: {} },
      categoryOverrides: { 'a.com': 'news' },
    });

    await runMaintenance({ now: at(11, 30) });
    const data = await chromeMock.storage.local.get(null);
    expect(data.goals.dailyGoalMs).toBe(3_600_000);
    expect(data.categoryOverrides).toEqual({ 'a.com': 'news' });
    expect(data.settings.retentionDays).toBe(30);
  });

  it('deletes old focus days with the same retention, and keeps badges and best streaks', async () => {
    const chromeMock = await setup({ days: ['2026-11-30'] });
    await chromeMock.storage.local.set({
      'focusDay:2026-09-01': {
        date: '2026-09-01',
        sessions: 1,
        focusMs: 1_500_000,
        longestMs: 1_500_000,
      },
      'focusDay:2026-11-20': {
        date: '2026-11-20',
        sessions: 1,
        focusMs: 1_500_000,
        longestMs: 1_500_000,
      },
      achievements: {
        earned: { 'first-session': '2026-09-01' },
        best: { focus: 3, goal: 0 },
        days: { '2026-09-01': 'met' },
        lastClosed: '2026-09-01',
      },
    });

    await runMaintenance({ now: at(11, 30) });
    const data = await chromeMock.storage.local.get(null);
    expect(data['focusDay:2026-09-01']).toBeUndefined();
    expect(data['focusDay:2026-11-20']).toBeDefined();
    expect(data.achievements.earned).toEqual({ 'first-session': '2026-09-01' });
    expect(data.achievements.best.focus).toBe(3);
    expect(data.achievements.days).toEqual({});
  });

  it('works on an empty store', async () => {
    await setup();
    expect(await runMaintenance({ now: at(11, 30) })).toEqual({
      ran: true,
      removedDays: 0,
      capped: false,
    });
  });
});

describe('safety against a wrong clock', () => {
  const dayKey = (offset) => {
    const d = new Date(2026, 5, 1 + offset, 12);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const oldDays = (count) => Array.from({ length: count }, (_, i) => dayKey(i));

  it('allows an automatic run to delete at most 14 days, oldest first', async () => {
    expect(MAX_AUTO_PRUNE_DAYS).toBe(14);
    const days = oldDays(40);
    await setup({ retentionDays: 30, days: [...days, '2026-11-30'] });

    const result = await runMaintenance({ now: at(11, 30) });
    expect(result).toEqual({ ran: true, removedDays: 14, capped: true });
    const left = await listUsageDateKeys();
    expect(left).not.toContain(days[0]);
    expect(left).not.toContain(days[13]); // the 14 oldest are gone
    expect(left).toContain(days[14]); // the 15th is still there
    expect(left).toContain('2026-11-30');
  });

  it('carries on the next day, so an honest backlog is still cleared, just gradually', async () => {
    const days = oldDays(20);
    await setup({ retentionDays: 30, days: [...days, '2026-11-30'] });

    await runMaintenance({ now: at(11, 30) });
    const second = await runMaintenance({ now: at(12, 1) });
    expect(second).toEqual({ ran: true, removedDays: 6, capped: false });
    expect(await listUsageDateKeys()).toEqual(['2026-11-30']);
  });

  it('lets a clock that is years ahead delete only 14 days a day, never the whole history', async () => {
    const days = oldDays(100);
    await setup({ retentionDays: 365, days });
    const result = await runMaintenance({ now: new Date(2099, 0, 1, 12).getTime() });
    expect(result.removedDays).toBe(14);
    expect(await listUsageDateKeys()).toHaveLength(86);
  });

  it('has no limit when forced, because the user chose the new retention and saw how many days go', async () => {
    const days = oldDays(40);
    await setup({ retentionDays: 30, days: [...days, '2026-11-30'] });
    const result = await runMaintenance({ now: at(11, 30), force: true });
    expect(result).toEqual({ ran: true, removedDays: 40, capped: false });
    expect(await listUsageDateKeys()).toEqual(['2026-11-30']);
  });

  it('is not capped when a normal run has only a day or two to delete', async () => {
    await setup({ retentionDays: 30, days: ['2026-10-01', '2026-10-02', '2026-11-30'] });
    expect(await runMaintenance({ now: at(11, 30) })).toEqual({
      ran: true,
      removedDays: 2,
      capped: false,
    });
  });

  it('applies the same cap to focus days, keeping the goal results of days that are still there', async () => {
    const chromeMock = await setup({ retentionDays: 30, days: ['2026-11-30'] });
    const focus = {};
    const results = {};
    for (const date of oldDays(20)) {
      focus[`focusDay:${date}`] = { date, sessions: 1, focusMs: 1_500_000, longestMs: 1_500_000 };
      results[date] = 'met';
    }
    await chromeMock.storage.local.set({
      ...focus,
      achievements: {
        earned: {},
        best: { focus: 0, goal: 0 },
        days: results,
        lastClosed: '2026-11-29',
      },
    });

    const result = await runMaintenance({ now: at(11, 30) });
    expect(result.capped).toBe(true);
    const data = await chromeMock.storage.local.get(null);
    const left = Object.keys(data).filter((key) => key.startsWith('focusDay:'));
    expect(left).toHaveLength(6);
    // A result is kept for every day whose focus record is still there.
    for (const key of left)
      expect(data.achievements.days[key.slice('focusDay:'.length)]).toBe('met');
  });
});

beforeEach(() => vi.useRealTimers());
