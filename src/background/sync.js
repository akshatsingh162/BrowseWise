import { getSettings } from '../shared/storage/settings-repo.js';
import { addUsage } from '../shared/storage/usage-repo.js';
import { TRACKER_STATE_KEY, loadTrackerState } from './session-store.js';
import { advance, createInitialState, resolveTrackedDomain } from './tracker.js';

/**
 * The bridge between Chrome and the pure tracker.
 *
 * Design: Chrome events are treated as HINTS TO RE-READ THE TRUTH, not as data.
 * Whatever event woke us, we ask Chrome what is really focused, active and idle
 * right now. This makes the engine self-healing: a missed or reordered event is
 * corrected by the next event or heartbeat.
 *
 * The function is also STATELESS. All state is loaded from storage on entry and
 * saved on exit, so it behaves identically on a freshly woken service worker.
 *
 * Callers must run these one at a time (service-worker.js uses a queue).
 */

/** What Chrome says is focused right now. Never throws. */
export async function readBrowserState(settings) {
  let focusedWindow;
  try {
    focusedWindow = await chrome.windows.getLastFocused();
  } catch {
    // e.g. "No last-focused window": Chrome is running with no windows open.
    return { windowFocused: false, activeDomain: null, audible: false };
  }

  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, windowId: focusedWindow.id });
  } catch {
    tab = undefined;
  }

  return {
    windowFocused: focusedWindow.focused === true,
    activeDomain: resolveTrackedDomain(tab, settings),
    audible: tab?.audible === true,
  };
}

async function readIdleState(settings) {
  try {
    return await chrome.idle.queryState(settings.idleThresholdSeconds);
  } catch {
    return 'active';
  }
}

/**
 * Credits elapsed time to the previous state, then records the current one.
 *
 * @param {object} request
 * @param {number} request.now             timestamp captured when the event ARRIVED
 * @param {'active'|'idle'|'locked'} [request.idleState]
 *        idle state delivered by the event itself; skips the (racy) queryState call
 * @param {boolean} [request.resetCheckpoint]
 *        true at browser startup: do not credit anything for the time Chrome was closed
 * @param {AbortSignal} [request.signal]
 *        aborted when the queue has given up on this call; nothing is written after that
 */
export async function syncTracking({ now, idleState, resetCheckpoint = false, signal }) {
  const settings = await getSettings();
  const options = { countAudibleTabsAsActive: settings.countAudibleTabsAsActive };

  const stored = (await loadTrackerState()) ?? createInitialState(now);
  const previous = resetCheckpoint ? { ...stored, checkpointTs: now } : stored;

  const observed = await readBrowserState(settings);
  observed.idleState = idleState ?? (await readIdleState(settings));

  const { state, credit } = advance(previous, now, observed, options);

  // The checkpoint and the usage it accounts for are written in ONE storage call, so they
  // can never disagree: either both are saved or neither is. If the write fails, the old
  // checkpoint stays, and the next sync credits the whole interval (still limited by the
  // maximum credit for one gap). Nothing is lost and nothing is counted twice.
  //
  // If the queue gave up on this call while it waited for Chrome, `now` is stale: the tasks
  // that ran since may have saved a newer checkpoint. Writing then would move it backwards
  // and count time twice, so an abandoned call writes nothing.
  const written = await addUsage(credit?.domain ?? '', credit?.segments ?? [], {
    alsoWrite: { [TRACKER_STATE_KEY]: state },
    shouldWrite: () => !signal?.aborted,
  });

  return { state, credit: written ? credit : null, abandoned: !written };
}
