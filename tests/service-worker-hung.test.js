import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserMock } from './helpers/browser-mock.js';
import { DEFAULT_TASK_TIMEOUT_MS } from '../src/background/task-queue.js';

const T0 = new Date(2026, 10, 7, 10, 0, 0).getTime();
const github = { url: 'https://github.com/', audible: false, incognito: false };

/**
 * Loads the real service worker with fake timers already on (the queue's time limit is a
 * timer), against a fake Chrome whose first window query never answers until released.
 */
async function loadWorkerWithHungQuery() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(T0);

  const { chrome, browser } = createBrowserMock();
  const listeners = {};
  const event = (name) => ({ addListener: (fn) => (listeners[name] = fn) });
  const queryWindow = chrome.windows.getLastFocused;
  let release;
  let calls = 0;

  Object.assign(chrome, {
    runtime: {
      id: 'self',
      getURL: (path) => `chrome-extension://abc/${path}`,
      onInstalled: event('onInstalled'),
      onStartup: event('onStartup'),
      onMessage: event('onMessage'),
    },
    tabs: {
      ...chrome.tabs,
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
      onActivated: event('tabsActivated'),
      onUpdated: event('tabsUpdated'),
      onRemoved: event('tabsRemoved'),
      onReplaced: event('tabsReplaced'),
    },
    windows: {
      ...chrome.windows,
      getLastFocused: vi.fn((...args) => {
        calls += 1;
        if (calls > 1) return queryWindow(...args);
        return new Promise((resolve) => (release = () => resolve(queryWindow(...args))));
      }),
      update: vi.fn(async () => ({})),
      onFocusChanged: event('focus'),
    },
    idle: { ...chrome.idle, onStateChanged: event('idle') },
    alarms: {
      onAlarm: event('alarm'),
      get: vi.fn(async () => ({ name: 'browsewise-heartbeat' })),
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => true),
    },
    permissions: { contains: vi.fn(async () => false), onAdded: event('permissionsAdded') },
  });
  chrome.storage.onChanged = event('storageChanged');

  vi.stubGlobal('chrome', chrome);
  vi.resetModules();
  await import('../src/background/service-worker.js');
  browser.tab = github;
  await vi.advanceTimersByTimeAsync(50); // the worker's own start-up task
  return { chrome, listeners, release: () => release() };
}

const stored = (chrome) => chrome.storage.local.get(null);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a Chrome call that never answers', () => {
  it('does not stall tracking: the next task runs once the first is given up on', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { chrome, listeners } = await loadWorkerWithHungQuery();

    listeners.focus(); // starts a tracking task that waits for Chrome forever
    listeners.focus(); // a second one queues behind it
    await vi.advanceTimersByTimeAsync(DEFAULT_TASK_TIMEOUT_MS - 1000);
    expect((await stored(chrome))['tracker:state']).toBeUndefined(); // still waiting

    await vi.advanceTimersByTimeAsync(2000); // the limit passes
    await vi.waitFor(async () =>
      expect((await stored(chrome))['tracker:state']).toMatchObject({ activeDomain: 'github.com' }),
    );
    expect(errorLog.mock.calls.some(([text]) => String(text).includes('failed'))).toBe(true);
  });

  it('does not write when Chrome finally answers the abandoned task', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { chrome, listeners, release } = await loadWorkerWithHungQuery();

    listeners.focus();
    listeners.focus();
    await vi.advanceTimersByTimeAsync(DEFAULT_TASK_TIMEOUT_MS + 1000);
    await vi.waitFor(async () => expect((await stored(chrome))['tracker:state']).toBeDefined());
    const before = JSON.stringify(await stored(chrome));

    release(); // the stale task wakes up, holding a timestamp from long ago
    await vi.advanceTimersByTimeAsync(100);
    expect(JSON.stringify(await stored(chrome))).toBe(before);
  });

  it('answers a request that waited behind the stuck task once the queue reaches it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { listeners } = await loadWorkerWithHungQuery();

    listeners.focus(); // the stuck tracking task is first in the queue
    let answer;
    listeners.onMessage(
      { type: 'GET_LIVE_SNAPSHOT' },
      { id: 'self' },
      (response) => (answer = response),
    );
    expect(answer).toBeUndefined();

    await vi.advanceTimersByTimeAsync(DEFAULT_TASK_TIMEOUT_MS + 1000);
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(answer).toEqual({ ok: true });
  });
});
