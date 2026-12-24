import { AsyncLocalStorage } from 'node:async_hooks';
import { type Command, container } from '@sapphire/framework';
import { limits } from './config.js';

/**
 * Sapphire takes a command's cooldown before the command runs, so on its own a usage error would
 * lock the user out as a finished image does: `?deepfry` with no image, then the corrected retry
 * refused. The image cooldown is there to space out image jobs, so a run that started none hands
 * its cooldown back.
 */
interface Run {
  /** whether this run keeps its cooldown: it started an image job, or asked to keep it */
  counts: boolean;
}

const runs = new AsyncLocalStorage<Run>();

/**
 * When each user last got a command's cooldown back, by `command:user`. A second run in a row
 * that starts no job keeps its cooldown: a corrected retry goes through at once, but repeating a
 * failing command (each costs a public card, and a lookup for an unknown user) is spaced out.
 */
const refunds = new Map<string, number>();
const maxRefunds = 5000;

/** Whether `key` may have its cooldown back now, noting it when so. */
function claimRefund(key: string, now: number): boolean {
  const last = refunds.get(key);
  if (last !== undefined && now - last < limits.cooldownMs) return false;
  if (refunds.size >= maxRefunds) {
    for (const [other, at] of refunds) if (now - at >= limits.cooldownMs) refunds.delete(other);
    if (refunds.size >= maxRefunds) refunds.clear();
  }
  refunds.set(key, now);
  return true;
}

/** Forgets who got a cooldown back (tests). */
export function forgetImageRefunds(): void {
  refunds.clear();
}

/** One user's entry in Sapphire's cooldown precondition (`@sapphire/ratelimits`). */
interface Bucket {
  expires: number;
}

/** The cooldown precondition's buckets of `command`, keyed by user (the default scope). */
function buckets(command: Command): Map<string, Bucket> | undefined {
  const cooldown = container.stores.get('preconditions').get('Cooldown') as
    | { buckets?: WeakMap<Command, Map<string, Bucket>> }
    | undefined;
  return cooldown?.buckets?.get(command);
}

/**
 * Runs an image command's `messageRun`, `chatInputRun` or `contextMenuRun` body, and gives
 * `userId` their cooldown for `command` back unless an image job started in it (`queuedJob`) or it
 * called `keepImageCooldown`, once per cooldown window (`claimRefund`). A job refused before it starts (the user's other job is still
 * running, or the queue is full) hands it back too; one that started and failed keeps it.
 */
export async function imageCooldown<T>(
  command: Command,
  userId: string,
  run: () => Promise<T>,
): Promise<T> {
  const taken = buckets(command)?.get(userId);
  const expires = taken?.expires;
  const state: Run = { counts: false };
  try {
    return await runs.run(state, run);
  } finally {
    // Only the cooldown this run took: a slow run can outlast it, and a later run's is not ours.
    const held = buckets(command);
    const current = held?.get(userId);
    if (
      !state.counts &&
      current &&
      current === taken &&
      current.expires === expires &&
      claimRefund(`${command.name}:${userId}`, Date.now())
    ) {
      held?.delete(userId);
    }
  }
}

/** Keeps the cooldown of the image command being run, for a branch that makes no image. */
export function keepImageCooldown(): void {
  const state = runs.getStore();
  if (state) state.counts = true;
}

/**
 * For `queuedJob`: call it where the job is requested, and the function it returns when the job
 * starts. A queued job starts from another run's turn, so the run is captured here, not there.
 */
export function imageJobStart(): () => void {
  const state = runs.getStore();
  return () => {
    if (state) state.counts = true;
  };
}
