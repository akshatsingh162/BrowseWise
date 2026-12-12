import { retentionCutoffKey } from '../shared/retention.js';
import { pruneFocusDaysBefore } from '../shared/storage/focus-repo.js';
import { withStorageLock } from '../shared/storage/lock.js';
import { getSettings } from '../shared/storage/settings-repo.js';
import { pruneUsageBefore } from '../shared/storage/usage-repo.js';
import { toLocalDateKey } from '../shared/time.js';

/**
 * Housekeeping: delete days older than the retention setting.
 *
 * It runs at most once per local day, which keeps it to a single cheap storage read
 * on every other heartbeat. It is forced when settings change, so shortening the
 * retention takes effect straight away. Today is never deleted: the retention
 * cannot be shorter than 7 days.
 *
 * Safety against a wrong clock: everything older than the cutoff is deleted, and the cutoff
 * comes from the system date. If that date were wrong (set years ahead, or a bad clock
 * during start-up), one run would delete a large part of the history. So an automatic daily
 * run deletes at most MAX_AUTO_PRUNE_DAYS days, oldest first. A normal day expires one day,
 * so this changes nothing in everyday use, but a bad clock can only do limited damage per
 * day, and it is noticed long before it matters. The cap is lifted only when the user
 * changes the retention setting themselves (`force`), because they saw and confirmed
 * exactly how many days that deletes.
 */

export const MAINTENANCE_KEY = 'maintenance';

/** Most days an automatic run may delete. */
export const MAX_AUTO_PRUNE_DAYS = 14;

/**
 * @param {object} [options]
 * @param {number} [options.now] epoch ms
 * @param {boolean} [options.force] run even if it already ran today, with no limit on the number
 *        of days deleted (used when the user changes the retention setting)
 * @returns {Promise<{ran: boolean, removedDays: number, capped: boolean}>}
 */
export async function runMaintenance({ now = Date.now(), force = false } = {}) {
  const todayKey = toLocalDateKey(now);

  if (!force) {
    const stored = await chrome.storage.local.get(MAINTENANCE_KEY);
    if (stored[MAINTENANCE_KEY]?.lastRunDate === todayKey)
      return { ran: false, removedDays: 0, capped: false };
  }

  const { retentionDays } = await getSettings();
  const cutoff = retentionCutoffKey(todayKey, retentionDays);
  const limit = force ? Infinity : MAX_AUTO_PRUNE_DAYS;
  const removedDays = await pruneUsageBefore(cutoff, { limit });
  // Focus days follow the same retention. Earned badges and best streaks are kept.
  const removedFocusDays = await pruneFocusDaysBefore(cutoff, { limit });

  await withStorageLock(() =>
    chrome.storage.local.set({ [MAINTENANCE_KEY]: { lastRunDate: todayKey } }),
  );
  // At the cap there may be more to delete; the next daily run carries on.
  return { ran: true, removedDays, capped: removedDays >= limit || removedFocusDays >= limit };
}
