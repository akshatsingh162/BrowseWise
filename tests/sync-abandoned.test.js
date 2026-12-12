import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserMock } from './helpers/browser-mock.js';
import { syncTracking } from '../src/background/sync.js';
import { getUsageForDate } from '../src/shared/storage/usage-repo.js';

/**
 * The queue gives up on a task that waits too long for Chrome. If Chrome then answers, that
 * task must not write: its timestamp is older than the checkpoint the tasks that ran in the
 * meantime have saved, so writing would move the checkpoint backwards and count time twice.
 */

const at = (minute, second = 0) => new Date(2026, 10, 7, 10, minute, second).getTime();
let chromeMock;
let browser;

beforeEach(() => {
  ({ chrome: chromeMock, browser } = createBrowserMock());
  vi.stubGlobal('chrome', chromeMock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const recorded = async () => (await getUsageForDate('2026-11-07')).domainMs['github.com'] ?? 0;
const savedCheckpoint = async () =>
  (await chromeMock.storage.local.get('tracker:state'))['tracker:state']?.checkpointTs;

/** Makes the next call to windows.getLastFocused wait until the test lets it answer. */
function holdNextWindowQuery() {
  const original = chromeMock.windows.getLastFocused;
  let release;
  let held = false;
  chromeMock.windows.getLastFocused = vi.fn((...args) => {
    if (held) return original(...args);
    held = true;
    return new Promise((resolve) => {
      release = () => resolve(original(...args));
    });
  });
  return { release: () => release() };
}

describe('syncTracking after it was given up on', () => {
  it('writes nothing, and cannot move the checkpoint backwards or count time twice', async () => {
    await syncTracking({ now: at(0, 0) });
    await syncTracking({ now: at(0, 30) });
    expect(await recorded()).toBe(30_000);

    // 10:01:00: this sync waits for Chrome and the queue gives up on it.
    const controller = new AbortController();
    const held = holdNextWindowQuery();
    const stale = syncTracking({ now: at(1, 0), signal: controller.signal });
    controller.abort();

    // Meanwhile a later task runs normally at 10:01:30 and credits the whole interval.
    await syncTracking({ now: at(1, 30) });
    expect(await recorded()).toBe(90_000);
    expect(await savedCheckpoint()).toBe(at(1, 30));

    // Chrome finally answers the abandoned sync.
    held.release();
    const result = await stale;

    expect(result.abandoned).toBe(true);
    expect(result.credit).toBeNull();
    expect(await recorded()).toBe(90_000); // not 120 s: nothing counted twice
    expect(await savedCheckpoint()).toBe(at(1, 30)); // not moved back to 10:01:00
  });

  it('writes normally when it was not abandoned', async () => {
    await syncTracking({ now: at(0, 0) });
    const result = await syncTracking({ now: at(0, 30), signal: new AbortController().signal });
    expect(result.abandoned).toBe(false);
    expect(result.credit).not.toBeNull();
    expect(await recorded()).toBe(30_000);
  });

  it('writes nothing if it was abandoned before it even started', async () => {
    await syncTracking({ now: at(0, 0) });
    const controller = new AbortController();
    controller.abort();
    const result = await syncTracking({ now: at(0, 30), signal: controller.signal });
    expect(result.abandoned).toBe(true);
    expect(await recorded()).toBe(0);
    expect(await savedCheckpoint()).toBe(at(0, 0));
  });

  it('writes the checkpoint and the usage together in a single storage call', async () => {
    await syncTracking({ now: at(0, 0) });
    const set = vi.spyOn(chromeMock.storage.local, 'set');
    await syncTracking({ now: at(0, 30) });
    expect(set).toHaveBeenCalledTimes(1);
    const [items] = set.mock.calls[0];
    expect(Object.keys(items).sort()).toEqual(['tracker:state', 'usage:2026-11-07']);
  });

  it('writes the checkpoint alone when there is nothing to credit', async () => {
    browser.tab = { url: 'chrome://extensions', audible: false, incognito: false };
    const set = vi.spyOn(chromeMock.storage.local, 'set');
    await syncTracking({ now: at(0, 0) });
    expect(set).toHaveBeenCalledTimes(1);
    expect(Object.keys(set.mock.calls[0][0])).toEqual(['tracker:state']);
  });
});
