import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createShutdown } from '../src/shutdown.js';

const logger = { info: vi.fn(), error: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

it('stops once, then exits with the code, however often it is asked', async () => {
  const stop = vi.fn(async () => {});
  const exit = vi.fn();
  const shutdown = createShutdown({ logger, stop, exit, timeoutMs: 1000 });
  await Promise.all([shutdown('SIGTERM', 0), shutdown('SIGINT', 0)]);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(exit).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledWith(0);
});

it('still exits when stopping fails', async () => {
  const exit = vi.fn();
  const shutdown = createShutdown({
    logger,
    stop: async () => {
      throw new Error('boom');
    },
    exit,
    timeoutMs: 1000,
  });
  await shutdown('uncaughtException', 1);
  expect(logger.error).toHaveBeenCalledWith('Shutdown failed', expect.any(Error));
  expect(exit).toHaveBeenCalledWith(1);
});

it('exits non-zero when stopping hangs past the timeout', async () => {
  const exit = vi.fn();
  const shutdown = createShutdown({
    logger,
    stop: () => new Promise(() => {}),
    exit,
    timeoutMs: 1000,
  });
  void shutdown('SIGTERM', 0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(exit).toHaveBeenCalledWith(1);
});

it('does not fire the timeout after a clean stop', async () => {
  const exit = vi.fn();
  const shutdown = createShutdown({ logger, stop: async () => {}, exit, timeoutMs: 1000 });
  await shutdown('SIGTERM', 0);
  await vi.advanceTimersByTimeAsync(5000);
  expect(exit).toHaveBeenCalledOnce();
});
