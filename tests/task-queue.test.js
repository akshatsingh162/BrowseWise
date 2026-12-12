import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TASK_TIMEOUT_MS,
  TaskTimeoutError,
  createTaskQueue,
} from '../src/background/task-queue.js';

const never = () => new Promise(() => {});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LIMIT = 40;

afterEach(() => vi.restoreAllMocks());

describe('ordering and failures', () => {
  it('runs tasks one at a time, in the order they arrived', async () => {
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    const log = [];
    const slow = queue.enqueue('slow', async () => {
      log.push('slow start');
      await delay(10);
      log.push('slow end');
    });
    const fast = queue.enqueue('fast', () => log.push('fast'));
    await Promise.all([slow, fast]);
    expect(log).toEqual(['slow start', 'slow end', 'fast']);
  });

  it('keeps running later tasks after one fails, and reports it with its label', async () => {
    const onFailure = vi.fn();
    const queue = createTaskQueue({ timeoutMs: LIMIT, onFailure });
    const ran = [];
    queue.enqueue('bad', async () => {
      throw new Error('boom');
    });
    queue.enqueue('good', () => ran.push('good'));
    await queue.enqueue('last', () => ran.push('last'));

    expect(ran).toEqual(['good', 'last']);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0][0]).toBe('bad');
    expect(onFailure.mock.calls[0][1].message).toBe('boom');
  });

  it('treats a task that throws immediately as a failure, not a crash', async () => {
    const onFailure = vi.fn();
    const queue = createTaskQueue({ timeoutMs: LIMIT, onFailure });
    await queue.enqueue('sync throw', () => {
      throw new Error('right away');
    });
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('never rejects, however a task ends', async () => {
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    await expect(queue.enqueue('a', () => Promise.reject(new Error('x')))).resolves.toBeUndefined();
    await expect(queue.enqueue('b', never)).resolves.toBeUndefined();
  });

  it('exports a sensible default limit', () => {
    expect(DEFAULT_TASK_TIMEOUT_MS).toBe(20_000);
  });
});

describe('a task that never finishes', () => {
  it('is given up on after the limit, and the queue carries on', async () => {
    const onFailure = vi.fn();
    const queue = createTaskQueue({ timeoutMs: LIMIT, onFailure });
    const ran = [];

    queue.enqueue('stuck', never);
    const started = Date.now();
    await queue.enqueue('after', () => ran.push('after'));

    expect(ran).toEqual(['after']);
    expect(Date.now() - started).toBeGreaterThanOrEqual(LIMIT - 5);
    expect(onFailure).toHaveBeenCalledTimes(1);
    const [label, error] = onFailure.mock.calls[0];
    expect(label).toBe('stuck');
    expect(error).toBeInstanceOf(TaskTimeoutError);
    expect(error.timeoutMs).toBe(LIMIT);
    expect(error.label).toBe('stuck');
  });

  it('aborts the task signal at the limit, and not for a task that finishes in time', async () => {
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    let stuckSignal;
    let quickSignal;
    queue.enqueue('stuck', (signal) => {
      stuckSignal = signal;
      return never();
    });
    await queue.enqueue('quick', (signal) => {
      quickSignal = signal;
    });
    expect(stuckSignal.aborted).toBe(true);
    expect(quickSignal.aborted).toBe(false);
  });

  it('does not let a late result or a late failure of the abandoned task surface', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    let rejectLate;
    queue.enqueue('late failure', () => new Promise((_, reject) => (rejectLate = reject)));
    await queue.enqueue('next', () => {});

    rejectLate(new Error('Chrome finally answered, with an error'));
    await delay(20);
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('lets the abandoned task see that it was abandoned when it finally resumes', async () => {
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    let release;
    const outcome = [];
    queue.enqueue('slow', async (signal) => {
      await new Promise((resolve) => (release = resolve));
      outcome.push(signal.aborted ? 'abandoned' : 'wrote');
    });
    await queue.enqueue('next', () => {});
    release();
    await delay(10);
    expect(outcome).toEqual(['abandoned']);
  });

  it('clears its timer when a task finishes in time', async () => {
    const clearTimer = vi.fn();
    const setTimer = vi.fn(() => 'timer-id');
    const queue = createTaskQueue({ timeoutMs: 1000, setTimer, clearTimer });
    await queue.enqueue('quick', () => {});
    expect(setTimer).toHaveBeenCalledWith(expect.any(Function), 1000);
    expect(clearTimer).toHaveBeenCalledWith('timer-id');
  });
});

describe('enqueueWithResult', () => {
  it('answers ok, with the value if there is one', async () => {
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    expect(await queue.enqueueWithResult('a', () => {})).toEqual({ ok: true });
    expect(await queue.enqueueWithResult('b', () => ({ state: 1 }))).toEqual({
      ok: true,
      value: { state: 1 },
    });
  });

  it('answers a failure with its message, and reports an unexpected one', async () => {
    const onFailure = vi.fn();
    const queue = createTaskQueue({ timeoutMs: LIMIT, onFailure });
    const result = await queue.enqueueWithResult('save', async () => {
      throw new Error('disk full');
    });
    expect(result).toEqual({ ok: false, error: 'disk full' });
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('does not report a refusal that is a normal answer', async () => {
    const onFailure = vi.fn();
    const queue = createTaskQueue({ timeoutMs: LIMIT, onFailure });
    const refusal = Object.assign(new Error('Only a break can be skipped.'), { expected: true });
    const result = await queue.enqueueWithResult('skip', () => {
      throw refusal;
    });
    expect(result).toEqual({ ok: false, error: 'Only a break can be skipped.' });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('answers a timed-out request with a message fit to show, and reports it', async () => {
    const onFailure = vi.fn();
    const queue = createTaskQueue({ timeoutMs: LIMIT, onFailure });
    const result = await queue.enqueueWithResult('stuck', never);
    expect(result).toEqual({
      ok: false,
      error: 'BrowseWise took too long to respond. Please try again.',
    });
    expect(onFailure.mock.calls[0][1]).toBeInstanceOf(TaskTimeoutError);
  });

  it('runs in order with plain tasks, and a stuck request does not block the next one', async () => {
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    const log = [];
    queue.enqueue('first', async () => {
      await delay(5);
      log.push('first');
    });
    const stuck = queue.enqueueWithResult('stuck', never);
    const after = queue.enqueueWithResult('after', () => 'done');
    expect((await stuck).ok).toBe(false);
    expect(await after).toEqual({ ok: true, value: 'done' });
    expect(log).toEqual(['first']);
  });

  it('never rejects', async () => {
    const queue = createTaskQueue({ timeoutMs: LIMIT });
    await expect(
      queue.enqueueWithResult('x', () => Promise.reject(new Error('no'))),
    ).resolves.toMatchObject({ ok: false });
  });
});
