import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { eq } from 'drizzle-orm';
import { jobRuns } from '../../db/schema.js';
import { track } from '../../shutdown.js';
import { scheduler } from './config.js';

export interface Job {
  name: string;
  everyMs: number;
  run(client: Client<true>, now: number): Promise<boolean>;
}

/**
 * How long after its last run a job is due again. A minute of slack: an interval tick can fire a
 * few milliseconds early, and without it that skips an hourly job for a whole hour. Kept small so
 * a restart soon after a run does not run the job again.
 */
const earlyTickSlackMs = 60_000;
const dueAfterMs = (job: Pick<Job, 'everyMs'>) => job.everyMs - earlyTickSlackMs;

/** Throws when two jobs share a name: they would share a `job_runs` row, so one would never run. */
export function startJobs(client: Client<true>, jobs: readonly Job[]): () => void {
  const names = new Set<string>();
  for (const { name } of jobs) {
    if (names.has(name)) {
      throw new Error(`Two scheduled jobs are called "${name}": give each its own name`);
    }
    names.add(name);
  }
  const running = new Set<string>();

  const runJob = async (job: Job, now: number): Promise<void> => {
    if (running.has(job.name)) return;
    running.add(job.name);
    try {
      const last = container.db.select().from(jobRuns).where(eq(jobRuns.name, job.name)).get();
      if (last && now - last.lastRunAt < dueAfterMs(job)) return;
      const done = await job.run(client, now);
      if (done) {
        container.db
          .insert(jobRuns)
          .values({ name: job.name, lastRunAt: now })
          .onConflictDoUpdate({ target: jobRuns.name, set: { lastRunAt: now } })
          .run();
      } else {
        container.logger.warn(`scheduler: ${job.name} did not finish`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      container.logger.warn(`scheduler: ${job.name} failed: ${message}`);
    } finally {
      running.delete(job.name);
    }
  };

  const tick = (): void => {
    const now = Date.now();
    for (const job of jobs) void track(runJob(job, now));
  };

  tick();
  const timer = setInterval(tick, scheduler.tickMs);
  timer.unref();
  return () => clearInterval(timer);
}
