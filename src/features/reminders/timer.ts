import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { track } from '../../shutdown.js';
import { reminderLimits } from './config.js';
import { type DeliveryResult, deliverReminder } from './deliver.js';
import {
  claimReminder,
  dueReminders,
  failReminder,
  nextReminderAt,
  retryReminder,
} from './store.js';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

/**
 * Delivers the reminders due now, a few at a time. Each row is claimed before it is sent, so a
 * crash mid-send loses at most that one fire and never repeats it; only a transient failure puts
 * the claim back for a retry.
 */
async function deliverDue(client: Client, stopped: () => boolean) {
  const { db } = container;
  let first = true;
  for (const row of dueReminders(db, Date.now(), reminderLimits.perWake)) {
    if (!first && reminderLimits.gapMs > 0) await wait(reminderLimits.gapMs);
    if (stopped()) return;
    const now = Date.now();
    const claimed = claimReminder(db, row, now);
    if (!claimed) continue;
    first = false;
    let result: DeliveryResult;
    try {
      result = await deliverReminder(client, claimed, row.dueAt, now);
    } catch {
      container.logger.warn(`Reminder #${row.id}: delivery failed`);
      result = 'transient';
    }
    // Outside the try: a database error after a send must never queue that send again.
    if (result === 'transient') retryReminder(db, row, claimed, Date.now());
    else if (result === 'terminal' || result === 'sent-last') failReminder(db, claimed, Date.now());
  }
}

/**
 * Starts the reminder timer: it sleeps until the next due reminder (at most `maxSleepMs`),
 * delivers what is due and sleeps again, and is re-armed whenever a reminder is created, snoozed
 * or cancelled. Reminders due while the bot was offline are caught up at once. Returns a stop
 * function.
 */
export function startReminderTimer(client: Client): () => void {
  container.reminderTimer?.stop();
  const { logger } = container;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let stopped = false;
  /** After a failed run, when the next run may start: set once, so a re-arm never pushes it. */
  let retryNotBefore: number | undefined;

  const arm = () => {
    if (stopped || running) return;
    clearTimeout(timer);
    timer = undefined;
    let next: number | undefined;
    try {
      next = nextReminderAt(container.db);
    } catch {
      logger.warn('Could not read the next reminder');
      next = Date.now() + reminderLimits.retryMs;
    }
    if (next === undefined) return;
    let delay = Math.min(Math.max(next - Date.now(), 0), reminderLimits.maxSleepMs);
    // After a failed run, wait before trying the same rows again instead of spinning.
    if (retryNotBefore !== undefined) delay = Math.max(delay, retryNotBefore - Date.now());
    timer = setTimeout(() => void wake(), delay);
    timer.unref?.();
  };

  const wake = async () => {
    timer = undefined;
    running = true;
    retryNotBefore = undefined;
    try {
      await track(deliverDue(client, () => stopped));
    } catch {
      retryNotBefore = Date.now() + reminderLimits.retryMs;
      logger.warn('Delivering reminders failed');
    } finally {
      running = false;
      arm();
    }
  };

  const handle = {
    rearm: arm,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      if (container.reminderTimer === handle) container.reminderTimer = undefined;
    },
  };
  container.reminderTimer = handle;
  arm();
  return handle.stop;
}
