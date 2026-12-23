import { EventEmitter } from 'node:events';
import { Listener } from '@sapphire/framework';
import { Client } from 'discord.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createShutdown,
  type ShutdownOptions,
  stopOnShutdown,
  stopTimers,
  track,
  trackListeners,
} from '../src/shutdown.js';
import { deferred } from './support/deferred.js';

const logger = { info: vi.fn(), error: vi.fn() };

const options = (overrides: Partial<ShutdownOptions>): ShutdownOptions => ({
  logger,
  stopIntake: async () => {},
  close: async () => {},
  exit: () => {},
  drainMs: 700,
  timeoutMs: 1000,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

it('closes once, then exits with the code, however often it is asked', async () => {
  const close = vi.fn(async () => {});
  const exit = vi.fn();
  const shutdown = createShutdown(options({ close, exit }));
  await Promise.all([shutdown('SIGTERM', 0), shutdown('SIGINT', 0)]);
  expect(close).toHaveBeenCalledTimes(1);
  expect(exit).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledWith(0);
});

it('still exits when stopping fails', async () => {
  const exit = vi.fn();
  const shutdown = createShutdown(
    options({
      close: async () => {
        throw new Error('boom');
      },
      exit,
    }),
  );
  await shutdown('uncaughtException', 1);
  expect(logger.error).toHaveBeenCalledWith('Shutdown failed', expect.any(Error));
  expect(exit).toHaveBeenCalledWith(1);
});

it('exits non-zero when stopping hangs past the timeout', async () => {
  const exit = vi.fn();
  const shutdown = createShutdown(options({ close: () => new Promise(() => {}), exit }));
  void shutdown('SIGTERM', 0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(exit).toHaveBeenCalledWith(1);
});

it('does not fire the timeout after a clean stop', async () => {
  const exit = vi.fn();
  const shutdown = createShutdown(options({ exit }));
  await shutdown('SIGTERM', 0);
  await vi.advanceTimersByTimeAsync(5000);
  expect(exit).toHaveBeenCalledOnce();
});

it('stops the intake, waits for tracked work, those it starts included, then closes', async () => {
  const order: string[] = [];
  const first = deferred<void>();
  const second = deferred<void>();
  void track(
    first.promise.then(() => {
      void track(second.promise.then(() => order.push('second')));
      order.push('first');
    }),
  );
  const exit = vi.fn();
  const shutdown = createShutdown(
    options({
      stopIntake: async () => void order.push('intake'),
      close: async () => void order.push('close'),
      exit,
    }),
  );
  const done = shutdown('SIGTERM', 0);
  await vi.advanceTimersByTimeAsync(100);
  first.resolve();
  await vi.advanceTimersByTimeAsync(100);
  expect(order).toEqual(['intake', 'first']);
  second.resolve();
  await done;
  expect(order).toEqual(['intake', 'first', 'second', 'close']);
  expect(exit).toHaveBeenCalledWith(0);
});

it('gives up on work at the bound and still closes', async () => {
  const work = deferred<void>();
  void track(work.promise);
  const close = vi.fn(async () => {});
  const exit = vi.fn();
  const done = createShutdown(options({ close, exit }))('SIGTERM', 0);
  await vi.advanceTimersByTimeAsync(699);
  expect(close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(close).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledWith(0);
  work.resolve();
});

it('does not wait for work after an uncaught exception', async () => {
  const work = deferred<void>();
  void track(work.promise);
  const stopIntake = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  await createShutdown(options({ stopIntake, close }))('uncaughtException', 1);
  expect(stopIntake).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  work.resolve();
});

it('waits for a listener run of a piece built after tracking started', async () => {
  const restore = trackListeners();
  try {
    const work = deferred<void>();
    class Slow extends Listener {
      public override run() {
        return work.promise;
      }
    }
    const emitter = new EventEmitter();
    // Sapphire subscribes this when the store loads the piece.
    const piece = new Slow(
      { name: 'slow', path: '', root: '', store: {} as never },
      { emitter, event: 'x' },
    ) as unknown as { _listener(): void };
    piece._listener();
    const close = vi.fn(async () => {});
    const done = createShutdown(options({ close }))('SIGTERM', 0);
    await vi.advanceTimersByTimeAsync(100);
    expect(close).not.toHaveBeenCalled();
    work.resolve();
    await done;
    expect(close).toHaveBeenCalledOnce();
  } finally {
    restore();
  }
});

it('stops each registered timer once', () => {
  const stop = vi.fn();
  stopOnShutdown(stop);
  stopTimers();
  stopTimers();
  expect(stop).toHaveBeenCalledOnce();
  // `clientReady` can fire after the gateway closed.
  const late = vi.fn();
  stopOnShutdown(late);
  expect(late).toHaveBeenCalledOnce();
});

it('can close the gateway alone, keeping the REST token for work in flight', async () => {
  const client = new Client({ intents: [] });
  client.token = 'token';
  await (client.ws as unknown as { destroy(): Promise<void> }).destroy();
  expect(client.token).toBe('token');
  await client.destroy();
});
