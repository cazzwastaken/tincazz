import { EventEmitter } from 'node:events';
import { container, Events } from '@sapphire/framework';
import { type Client, Status } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import {
  gatewayReady,
  gatewayWatchdog,
  startGatewayWatchdog,
} from '../src/features/health/index.js';
import { createShutdown, stopOnShutdown, stopTimers } from '../src/shutdown.js';
import { testEnv } from './support/env.js';

const { maxDownMs, everyMs } = gatewayWatchdog;

/** A client before login: no shards yet, the manager idle. */
function gateway() {
  const shard = { status: Status.Idle as Status };
  const ws = {
    status: Status.Idle as Status,
    destroyed: false,
    shards: new Map<number, typeof shard>(),
  };
  const client = Object.assign(new EventEmitter(), { ws });
  return {
    client: client as unknown as Client,
    ws,
    shard,
    ready() {
      ws.shards.set(0, shard);
      ws.status = Status.Ready;
      shard.status = Status.Ready;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('gatewayReady', () => {
  it('needs the manager and every shard ready', () => {
    const { client, ws, shard, ready } = gateway();
    expect(gatewayReady(client)).toBe(false);
    ready();
    expect(gatewayReady(client)).toBe(true);
    for (const status of [Status.Connecting, Status.Identifying, Status.Resuming]) {
      shard.status = status;
      expect(gatewayReady(client), Status[status]).toBe(false);
    }
    shard.status = Status.Ready;
    ws.destroyed = true;
    expect(gatewayReady(client)).toBe(false);
  });
});

describe('the gateway watchdog', () => {
  it('stays quiet through a normal start and a healthy connection', () => {
    const { client, ready } = gateway();
    const onDead = vi.fn();
    const stop = startGatewayWatchdog(client, onDead);
    // Not ready yet: the 90 s healthcheck start period passes well before the threshold.
    vi.advanceTimersByTime(90_000);
    ready();
    vi.advanceTimersByTime(maxDownMs * 10);
    expect(onDead).not.toHaveBeenCalled();
    stop();
  });

  it('gives up on a start that never becomes ready', () => {
    const { client } = gateway();
    const onDead = vi.fn();
    startGatewayWatchdog(client, onDead);
    vi.advanceTimersByTime(maxDownMs - 1);
    expect(onDead).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDead).toHaveBeenCalledTimes(1);
    expect(onDead).toHaveBeenCalledWith('the gateway has not been ready for 300 s');
  });

  it('gives up once on a reconnect that stays stuck, not on short outages', () => {
    const { client, shard, ready } = gateway();
    const onDead = vi.fn();
    startGatewayWatchdog(client, onDead);
    ready();
    vi.advanceTimersByTime(maxDownMs);

    // Outages shorter than the threshold, each ended by a resume, never add up.
    for (let outage = 0; outage < 5; outage++) {
      shard.status = Status.Connecting;
      vi.advanceTimersByTime(maxDownMs - everyMs);
      shard.status = Status.Ready;
      vi.advanceTimersByTime(everyMs);
    }
    expect(onDead).not.toHaveBeenCalled();

    shard.status = Status.Connecting;
    vi.advanceTimersByTime(maxDownMs);
    expect(onDead).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(maxDownMs * 3);
    expect(onDead).toHaveBeenCalledTimes(1);
  });

  it('gives up at once when a shard will not reconnect or the session is invalidated', () => {
    for (const [event, args, reason] of [
      [
        Events.ShardDisconnect,
        [{ code: 4014 }, 0],
        'the gateway closed with code 4014 and will not reconnect',
      ],
      [Events.Invalidated, [], 'the gateway session was invalidated'],
    ] as const) {
      const { client, ready } = gateway();
      const onDead = vi.fn();
      startGatewayWatchdog(client, onDead);
      ready();
      client.emit(event as never, ...(args as unknown as never[]));
      expect(onDead).toHaveBeenCalledWith(reason);
      client.emit(event as never, ...(args as unknown as never[]));
      vi.advanceTimersByTime(maxDownMs * 2);
      expect(onDead).toHaveBeenCalledTimes(1);
    }
  });

  it('does nothing once stopped', () => {
    const { client, shard, ready } = gateway();
    const onDead = vi.fn();
    const stop = startGatewayWatchdog(client, onDead);
    ready();
    stop();
    shard.status = Status.Connecting;
    client.emit(Events.ShardDisconnect as never, { code: 4004 } as never, 0 as never);
    vi.advanceTimersByTime(maxDownMs * 2);
    expect(onDead).not.toHaveBeenCalled();
  });

  // Last: `stopTimers` leaves the module stopping, as a real shutdown does.
  it('shuts down with exit code 1, and a graceful shutdown never trips it', async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const exit = vi.fn();
    const wire = () => {
      const stub = gateway();
      const shutdown = createShutdown({
        logger,
        // What `src/index.ts` does: the timers stop before the gateway closes.
        stopIntake: async () => {
          stopTimers();
          stub.shard.status = Status.Disconnected;
        },
        close: async () => {},
        exit,
        drainMs: 700,
        timeoutMs: 1000,
      });
      stopOnShutdown(startGatewayWatchdog(stub.client, () => void shutdown('gateway watchdog', 1)));
      stub.ready();
      return { ...stub, shutdown };
    };

    const stuck = wire();
    stuck.shard.status = Status.Connecting;
    await vi.advanceTimersByTimeAsync(maxDownMs);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);

    exit.mockClear();
    const graceful = wire();
    await graceful.shutdown('SIGTERM', 0);
    await vi.advanceTimersByTimeAsync(maxDownMs * 2);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });
});

describe('gateway event listeners', () => {
  it('log each connection event in one line', async () => {
    vi.useRealTimers();
    const client = createClient(testEnv);
    await client.stores.load();
    const lines: string[] = [];
    for (const level of ['info', 'warn', 'error'] as const) {
      vi.spyOn(container.logger, level).mockImplementation((line) => void lines.push(String(line)));
    }
    client.emit(Events.ShardReconnecting as never, 0 as never);
    client.emit(Events.ShardResume as never, 0 as never, 12 as never);
    client.emit(Events.ShardReady as never, 0 as never);
    client.emit(Events.ShardError as never, new Error('ECONNRESET') as never, 0 as never);
    client.emit(Events.ShardDisconnect as never, { code: 4014 } as never, 0 as never);
    client.emit(Events.Invalidated as never);
    await vi.waitFor(() => expect(lines).toHaveLength(6));
    expect(lines.sort()).toEqual([
      'Gateway shard 0 closed with code 4014 and will not reconnect',
      'Gateway shard 0 connection error',
      'Gateway shard 0 is ready',
      'Gateway shard 0 lost its connection, reconnecting',
      'Gateway shard 0 resumed (12 events replayed)',
      'The gateway session was invalidated',
    ]);
  });
});
