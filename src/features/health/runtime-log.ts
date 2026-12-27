import { monitorEventLoopDelay } from 'node:perf_hooks';
import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { stopOnShutdown } from '../../shutdown.js';
import { type ImageJobs, imageJobs } from '../imaging/jobs.js';
import type { Job } from '../scheduler/index.js';

export const runtimeLog = {
  /** How often the event loop is sampled. An idle loop reads as this value, not as 0. */
  sampleMs: 20,
  /**
   * A p99 loop delay from which the line is a warning. Measured: about 21 ms idle and 27 ms with
   * two caption jobs running without a break, and no code may hold the loop for over 50 ms (70 ms
   * here, with the sampling). So 100 ms means one sample in a hundred, all hour long, met a stall
   * nothing in the bot should cause.
   */
  warnP99Ms: 100,
} as const;

/** What the line reads, so a test can hand in fixed numbers. */
export interface RuntimeSources {
  loop: Pick<
    ReturnType<typeof monitorEventLoopDelay>,
    'enable' | 'disable' | 'reset' | 'percentile' | 'max'
  >;
  jobs: Pick<ImageJobs, 'active' | 'queued' | 'finished' | 'refused'>;
  memory(): Pick<NodeJS.MemoryUsage, 'rss' | 'heapUsed' | 'heapTotal'>;
  uptimeSeconds(): number;
}

const ms = (nanoseconds: number) => (nanoseconds / 1e6).toFixed(1);
const mb = (bytes: number) => Math.round(bytes / 1024 ** 2);

/**
 * The hourly `runtime:` log line: how responsive the process was and what it used since the line
 * before. Numbers only, never an ID or anything a user wrote. The first tick, at startup, only
 * starts the measuring, so every line covers a full hour (the first one the startup too). The
 * sampling ends at shutdown.
 */
export function createRuntimeLogJob(
  sources: RuntimeSources = {
    loop: monitorEventLoopDelay({ resolution: runtimeLog.sampleMs }),
    jobs: imageJobs,
    memory: () => process.memoryUsage(),
    uptimeSeconds: () => process.uptime(),
  },
  onShutdown: (stop: () => void) => void = stopOnShutdown,
): Job {
  const { loop, jobs } = sources;
  let started = false;
  let finished = 0;
  let refused = 0;

  const line = (client: Client<true>): string => {
    const memory = sources.memory();
    const fields = {
      uptime_s: Math.round(sources.uptimeSeconds()),
      loop_p50_ms: ms(loop.percentile(50)),
      loop_p99_ms: ms(loop.percentile(99)),
      loop_max_ms: ms(loop.max),
      rss_mb: mb(memory.rss),
      heap_used_mb: mb(memory.heapUsed),
      heap_total_mb: mb(memory.heapTotal),
      image_running: jobs.active,
      image_queued: jobs.queued,
      image_finished: jobs.finished - finished,
      image_refused: jobs.refused - refused,
      // -1 until the first heartbeat of a connection is answered.
      gateway_ping_ms: Math.round(client.ws.ping),
    };
    return `runtime: ${Object.entries(fields)
      .map(([name, value]) => `${name}=${value}`)
      .join(' ')}`;
  };

  return {
    name: 'runtime-log',
    everyMs: 0,
    run: async (client) => {
      if (started) {
        const slow = loop.percentile(99) / 1e6 >= runtimeLog.warnP99Ms;
        container.logger[slow ? 'warn' : 'info'](line(client));
      } else {
        loop.enable();
        onShutdown(() => void loop.disable());
        started = true;
      }
      loop.reset();
      finished = jobs.finished;
      refused = jobs.refused;
      return true;
    },
  };
}
