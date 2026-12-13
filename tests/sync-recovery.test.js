import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserMock } from './helpers/browser-mock.js';
import { syncTracking } from '../src/background/sync.js';
import { getUsageForDate } from '../src/shared/storage/usage-repo.js';

/**
 * What happens to recorded time when a background task fails part-way, for example
 * because Chrome stopped the service worker in the middle of it. Tracking is built so
 * that a failure can lose at most one short interval, and can never count time twice.
 */

const at = (hour, minute = 0, second = 0) => new Date(2026, 10, 7, hour, minute, second).getTime();
let chromeMock;

beforeEach(() => {
  ({ chrome: chromeMock } = createBrowserMock());
  vi.stubGlobal('chrome', chromeMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const recorded = async () => (await getUsageForDate('2026-11-07')).domainMs['github.com'] ?? 0;

/** Makes the Nth call to a storage method fail once, like a worker being stopped mid-task. */
function failOnce(method, callNumber) {
  const original = chromeMock.storage.local[method];
  let calls = 0;
  chromeMock.storage.local[method] = vi.fn(async (...args) => {
    calls += 1;
    if (calls === callNumber) throw new Error('No SW');
    return original(...args);
  });
}

describe('a task that fails before saving anything', () => {
  it('loses no time: the next event credits the whole interval', async () => {
    await syncTracking({ now: at(10, 0, 0) });
    expect(await recorded()).toBe(0);

    failOnce('get', 1); // the very first read of the next task fails
    await expect(syncTracking({ now: at(10, 0, 30) })).rejects.toThrow('No SW');
    expect(await recorded()).toBe(0);

    await syncTracking({ now: at(10, 1, 0) });
    expect(await recorded()).toBe(60_000);
  });
});

describe('a task whose storage write fails', () => {
  const savedCheckpoint = async () =>
    (await chromeMock.storage.local.get('tracker:state'))['tracker:state']?.checkpointTs;

  it('loses nothing: the checkpoint and the usage are written together, so neither is saved', async () => {
    await syncTracking({ now: at(10, 0, 0) });
    await syncTracking({ now: at(10, 0, 30) });
    expect(await recorded()).toBe(30_000);

    // The checkpoint and the usage go out in ONE storage call, so a failure leaves both as they were.
    failOnce('set', 1);
    await expect(syncTracking({ now: at(10, 1, 0) })).rejects.toThrow('No SW');
    expect(await recorded()).toBe(30_000);
    expect(await savedCheckpoint()).toBe(at(10, 0, 30)); // not moved ahead

    // The next sync credits the whole interval since the saved checkpoint.
    await syncTracking({ now: at(10, 1, 30) });
    expect(await recorded()).toBe(90_000); // exactly the 90 seconds that really passed
  });

  it('never counts any time twice, even after several failed writes in a row', async () => {
    await syncTracking({ now: at(10, 0, 0) });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      failOnce('set', 1);
      await expect(syncTracking({ now: at(10, 0, attempt * 10) })).rejects.toThrow('No SW');
    }
    await syncTracking({ now: at(10, 1, 0) });
    expect(await recorded()).toBe(60_000);
  });

  it('still discards a gap longer than the maximum credit, as it always did', async () => {
    await syncTracking({ now: at(10, 0, 0) });
    await syncTracking({ now: at(10, 0, 30) });
    failOnce('set', 1);
    await expect(syncTracking({ now: at(10, 1, 0) })).rejects.toThrow();

    // Five minutes later: the old checkpoint is too far back, so that gap is dropped, not guessed.
    await syncTracking({ now: at(10, 5, 30) });
    expect(await recorded()).toBe(30_000);
    await syncTracking({ now: at(10, 6, 0) });
    expect(await recorded()).toBe(60_000);
  });
});

describe('repeated failures', () => {
  it('never produce more recorded time than really passed', async () => {
    await syncTracking({ now: at(10, 0, 0) });
    for (let i = 1; i <= 4; i += 1) {
      failOnce('get', 1);
      await expect(syncTracking({ now: at(10, 0, i * 20) })).rejects.toThrow();
    }
    await syncTracking({ now: at(10, 1, 40) });
    expect(await recorded()).toBeLessThanOrEqual(100_000);
    expect(await recorded()).toBe(100_000);
  });
});
