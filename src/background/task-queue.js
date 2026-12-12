import { errorMessage } from './errors.js';

/**
 * The service worker's task queue: everything that touches tracking, the focus timer or
 * data runs one task at a time, in arrival order.
 *
 * Two guarantees beyond ordering:
 *
 *  1. A failing task never blocks the ones after it.
 *  2. A task that never finishes cannot block them either. Chrome calls such as
 *     tabs.query() can, rarely, never answer. Each task therefore has a time limit; when it
 *     is reached the task is given up on, the failure is reported, and the queue moves on.
 *
 * Giving up on a task does not stop it, because JavaScript cannot cancel a pending call. If
 * Chrome answers later, the task would carry on with stale information (a timestamp from
 * before the tasks that ran in the meantime) and could overwrite newer state. So every task
 * receives an AbortSignal, which is aborted at the time limit, and a task must check it
 * before it writes anything. See sync.js for how tracking does that.
 */

export const DEFAULT_TASK_TIMEOUT_MS = 20_000;

/** The message is what a person sees if a button press could not be served in time. */
export class TaskTimeoutError extends Error {
  constructor(label, timeoutMs) {
    super('BrowseWise took too long to respond. Please try again.');
    this.name = 'TaskTimeoutError';
    this.label = label;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * @param {object} [options]
 * @param {number} [options.timeoutMs] time limit for one task
 * @param {(label: string, error: unknown) => void} [options.onFailure] called for failures
 *        that are not expected (see FocusCommandError.expected)
 * @param {typeof setTimeout} [options.setTimer] injectable for tests
 * @param {typeof clearTimeout} [options.clearTimer] injectable for tests
 */
export function createTaskQueue({
  timeoutMs = DEFAULT_TASK_TIMEOUT_MS,
  onFailure = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let tail = Promise.resolve();

  /** Runs one task against the time limit. Rejects on failure or timeout. */
  function runWithLimit(label, task) {
    const controller = new AbortController();
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimer(() => {
        controller.abort();
        reject(new TaskTimeoutError(label, timeoutMs));
      }, timeoutMs);
    });

    // Started in a microtask, so a task that throws at once is still just a rejection.
    const work = Promise.resolve().then(() => task(controller.signal));
    // If the limit wins and the task fails later, that late failure must not surface as an
    // unhandled rejection.
    work.catch(() => {});

    return Promise.race([work, limit]).finally(() => clearTimer(timer));
  }

  return {
    /**
     * Queues a task. Resolves when it has run (or failed, or timed out); never rejects.
     * @param {string} label
     * @param {(signal: AbortSignal) => unknown} task
     */
    enqueue(label, task) {
      tail = tail.then(() => runWithLimit(label, task)).catch((error) => onFailure(label, error));
      return tail;
    },

    /**
     * Queues a task whose outcome the caller needs (a message that must be answered).
     * Resolves to `{ ok: true }` (with `value` if the task returned one) or
     * `{ ok: false, error }`; never rejects.
     * @param {string} label
     * @param {(signal: AbortSignal) => unknown} task
     */
    enqueueWithResult(label, task) {
      const result = tail.then(async () => {
        try {
          const value = await runWithLimit(label, task);
          return value === undefined ? { ok: true } : { ok: true, value };
        } catch (error) {
          // A refused request (for example skipping a focus session) is a normal answer.
          if (!error?.expected) onFailure(label, error);
          return { ok: false, error: errorMessage(error) };
        }
      });
      tail = result.then(() => {});
      return result;
    },
  };
}
