import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRuntimeLogJob,
  type RuntimeSources,
  runtimeLog,
} from '../src/features/health/runtime-log.js';
import { ImageJobs } from '../src/features/imaging/jobs.js';
import { deferred } from './support/deferred.js';

const client = { ws: { ping: 41.6 } } as Client<true>;
const megabyte = 1024 ** 2;

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks();
  container.logger = logger as never;
});

/** A loop histogram that holds the delays given since its last reset, in milliseconds. */
function fakeLoop() {
  let delays: number[] = [];
  return {
    enable: vi.fn(() => true),
    disable: vi.fn(() => true),
    reset: vi.fn(() => {
      delays = [];
    }),
    percentile: (percent: number) => {
      const sorted = delays.toSorted((a, b) => a - b);
      return (sorted[Math.ceil((percent / 100) * sorted.length) - 1] ?? 0) * 1e6;
    },
    get max() {
      return Math.max(0, ...delays) * 1e6;
    },
    add: (...ms: number[]) => delays.push(...ms),
  };
}

function setup() {
  const loop = fakeLoop();
  const jobs = new ImageJobs({ concurrency: 1, queueSize: 1 });
  let uptime = 5;
  const sources: RuntimeSources = {
    loop,
    jobs,
    memory: () => ({ rss: 210 * megabyte, heapUsed: 80 * megabyte, heapTotal: 96 * megabyte }),
    uptimeSeconds: () => uptime,
  };
  const stops: (() => void)[] = [];
  const job = createRuntimeLogJob(sources, (stop) => stops.push(stop));
  const hour = async () => {
    uptime += 3600;
    await job.run(client, uptime * 1000);
  };
  return { loop, jobs, job, stops, hour };
}

describe('the hourly runtime line', () => {
  it('starts measuring at startup and says nothing yet', async () => {
    const { job, loop } = setup();
    expect(await job.run(client, 0)).toBe(true);
    expect(loop.enable).toHaveBeenCalledTimes(1);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reports the hour in one line of numbers', async () => {
    const { job, jobs, loop, hour } = setup();
    await job.run(client, 0);
    loop.add(...Array(98).fill(20), 48.25, 95);
    await jobs.run('1', async () => 'ok');
    await expect(jobs.run('1', () => Promise.reject(new Error('broken')))).rejects.toThrow();
    const gate = deferred();
    const running = jobs.run('2', () => gate.promise);
    const queued = jobs.run('3', async () => 'ok');
    await expect(jobs.run('2', async () => 'ok')).rejects.toThrow();
    await expect(jobs.run('4', async () => 'ok')).rejects.toThrow();
    await hour();
    expect(logger.info.mock.calls).toEqual([
      [
        'runtime: uptime_s=3605 loop_p50_ms=20.0 loop_p99_ms=48.3 loop_max_ms=95.0 rss_mb=210 ' +
          'heap_used_mb=80 heap_total_mb=96 image_running=1 image_queued=1 image_finished=2 ' +
          'image_refused=2 gateway_ping_ms=42',
      ],
    ]);
    gate.resolve();
    await Promise.all([running, queued]);
  });

  it('counts each hour on its own', async () => {
    const { job, jobs, loop, hour } = setup();
    await job.run(client, 0);
    loop.add(90);
    await jobs.run('1', async () => 'ok');
    await hour();
    loop.add(20);
    await jobs.run('1', async () => 'ok');
    await jobs.run('1', async () => 'ok');
    await hour();
    expect(logger.info.mock.calls[1]?.[0]).toContain('loop_max_ms=20.0');
    expect(logger.info.mock.calls[1]?.[0]).toContain('image_finished=2 image_refused=0');
  });

  it('warns when the loop was often held up, not for one long stall', async () => {
    const { job, loop, hour } = setup();
    await job.run(client, 0);
    loop.add(...Array(199).fill(20), 5000);
    await hour();
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    loop.add(...Array(97).fill(20), ...Array(3).fill(runtimeLog.warnP99Ms));
    await hour();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    // The slow hour is over: the next line is routine again.
    loop.add(20);
    await hour();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledTimes(2);
  });

  it('stops sampling at shutdown', async () => {
    const { job, loop, stops, hour } = setup();
    await job.run(client, 0);
    await hour();
    expect(stops).toHaveLength(1);
    expect(loop.disable).not.toHaveBeenCalled();
    stops[0]?.();
    expect(loop.disable).toHaveBeenCalledTimes(1);
  });

  it("reads Node's own histogram in milliseconds", async () => {
    let stop = () => {};
    const job = createRuntimeLogJob(undefined, (given) => {
      stop = given;
    });
    await job.run(client, 0);
    // The histogram samples the platform's own clock, so this one wait has to be real.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await job.run(client, 0);
    stop();
    const text = String([...logger.info.mock.calls, ...logger.warn.mock.calls][0]?.[0]);
    const p50 = Number(/loop_p50_ms=([\d.]+)/.exec(text)?.[1]);
    expect(p50).toBeGreaterThanOrEqual(1);
    expect(p50).toBeLessThan(2000);
    expect(text).toMatch(/^runtime: (?:[a-z0-9_]+=-?[\d.]+ ?)+$/);
  });
});
