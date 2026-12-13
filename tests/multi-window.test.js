import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChromeMock } from './helpers/chrome-mock.js';
import { syncTracking } from '../src/background/sync.js';
import { getUsageForDate } from '../src/shared/storage/usage-repo.js';

/**
 * Tracking with several browser windows. The single-window tests cannot show that a background
 * window is ignored, or that switching windows never counts the same second twice, so this file
 * models a browser with real windows: each has its own tabs, one of them is focused, and Chrome
 * itself may have lost focus to another application.
 */

const at = (minute, second = 0) => new Date(2026, 10, 7, 10, minute, second).getTime();
const DAY = '2026-11-07';

const tab = (url, { active = true, incognito = false } = {}) => ({ url, active, incognito });

let chromeMock;
let browser;

beforeEach(() => {
  const base = createChromeMock();
  browser = {
    focusedWindowId: 1,
    chromeFocused: true,
    windows: {
      1: { tabs: [tab('https://github.com/')] },
      2: { tabs: [tab('https://www.youtube.com/watch?v=1')] },
    },
  };
  chromeMock = {
    ...base,
    windows: {
      getLastFocused: async () => ({ id: browser.focusedWindowId, focused: browser.chromeFocused }),
    },
    tabs: {
      query: async ({ windowId }) =>
        (browser.windows[windowId]?.tabs ?? [])
          .filter((candidate) => candidate.active)
          .map((candidate, index) => ({ id: windowId * 100 + index, windowId, ...candidate })),
    },
    idle: { queryState: vi.fn(async () => 'active'), setDetectionInterval: vi.fn() },
  };
  vi.stubGlobal('chrome', chromeMock);
});

afterEach(() => vi.unstubAllGlobals());

const domainMs = async () => (await getUsageForDate(DAY)).domainMs;
const total = async () => Object.values(await domainMs()).reduce((sum, ms) => sum + ms, 0);

describe('tracking across several windows', () => {
  it('credits only the focused window, and never the active tab of a background window', async () => {
    await syncTracking({ now: at(0, 0) });
    await syncTracking({ now: at(0, 30) });
    await syncTracking({ now: at(1, 0) });
    // Window 2 shows YouTube the whole time, but it is never focused.
    expect(await domainMs()).toEqual({ 'github.com': 60_000 });
  });

  it('follows focus from one window to the other without counting a second twice', async () => {
    await syncTracking({ now: at(0, 0) });
    browser.focusedWindowId = 2;
    await syncTracking({ now: at(0, 20) }); // the 20 s before the switch belong to window 1
    await syncTracking({ now: at(0, 50) });
    browser.focusedWindowId = 1;
    await syncTracking({ now: at(1, 10) });

    // Each interval goes to what was focused at its start: github 0:00 to 0:20, YouTube 0:20 to 1:10.
    expect(await domainMs()).toEqual({ 'github.com': 20_000, 'youtube.com': 50_000 });
    expect(await total()).toBe(70_000); // exactly the 70 s that passed
  });

  it('ignores tab changes in a window that is not focused', async () => {
    await syncTracking({ now: at(0, 0) });
    browser.windows[2].tabs = [tab('https://wikipedia.org/')]; // changed in the background
    await syncTracking({ now: at(0, 30) });
    expect(await domainMs()).toEqual({ 'github.com': 30_000 });
  });

  it('credits the active tab of the focused window, not its other tabs', async () => {
    browser.windows[1].tabs = [
      tab('https://github.com/', { active: false }),
      tab('https://stackoverflow.com/'),
    ];
    await syncTracking({ now: at(0, 0) });
    await syncTracking({ now: at(0, 30) });
    expect(await domainMs()).toEqual({ 'stackoverflow.com': 30_000 });
  });

  it('counts nothing while Chrome is not the focused application', async () => {
    await syncTracking({ now: at(0, 0) });
    browser.chromeFocused = false; // the user switched to another program
    await syncTracking({ now: at(0, 30) });
    await syncTracking({ now: at(1, 0) });
    await syncTracking({ now: at(1, 30) });
    browser.chromeFocused = true;
    await syncTracking({ now: at(2, 0) });
    await syncTracking({ now: at(2, 30) });
    expect(await domainMs()).toEqual({ 'github.com': 60_000 }); // 30 s before leaving, 30 s after
  });

  it('does not track a focused private window, and resumes when a normal one is focused', async () => {
    browser.windows[2].tabs = [tab('https://news.ycombinator.com/', { incognito: true })];
    await syncTracking({ now: at(0, 0) });
    browser.focusedWindowId = 2;
    await syncTracking({ now: at(0, 30) });
    await syncTracking({ now: at(1, 0) });
    browser.focusedWindowId = 1;
    await syncTracking({ now: at(1, 30) });
    await syncTracking({ now: at(2, 0) });
    const result = await domainMs();
    expect(Object.keys(result)).toEqual(['github.com']);
    expect(result['news.ycombinator.com']).toBeUndefined();
  });

  it('survives the worker being stopped between syncs (the checkpoint is in storage)', async () => {
    await syncTracking({ now: at(0, 0) });
    await syncTracking({ now: at(0, 30) });
    // A suspended worker keeps nothing in memory: the next sync only has what is in storage.
    vi.resetModules();
    const fresh = await import('../src/background/sync.js');
    browser.focusedWindowId = 2;
    await fresh.syncTracking({ now: at(1, 0) });
    await fresh.syncTracking({ now: at(1, 30) });
    expect(await domainMs()).toEqual({ 'github.com': 60_000, 'youtube.com': 30_000 });
  });

  it('never credits more than the time that passed, however the focus jumps around', async () => {
    // A fixed pseudo-random script of focus changes, one sync every 7 seconds.
    let seed = 12345;
    const next = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    let clock = at(0, 0);
    await syncTracking({ now: clock });
    const start = clock;
    for (let step = 0; step < 200; step += 1) {
      const roll = next();
      if (roll < 0.35) browser.focusedWindowId = browser.focusedWindowId === 1 ? 2 : 1;
      else if (roll < 0.5) browser.chromeFocused = !browser.chromeFocused;
      clock += 7_000;
      await syncTracking({ now: clock });
    }
    const elapsed = clock - start;
    expect(await total()).toBeLessThanOrEqual(elapsed);
    expect(await total()).toBeGreaterThan(0);
  });
});
