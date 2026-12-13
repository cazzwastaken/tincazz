import { container } from '@sapphire/framework';
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  sql,
} from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { reminders } from '../../db/schema.js';
import { reminderLimits } from './config.js';

export type Reminder = typeof reminders.$inferSelect;

export interface NewReminder {
  userId: string;
  text: string;
  sourceUrl: string | null;
  target: 'dm' | 'channel';
  guildId: string | null;
  channelId: string | null;
  delayMs: number;
  intervalMs: number | null;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** The reminder timer, once started: re-armed after a create, snooze or cancel. */
    reminderTimer?: { rearm(): void; stop(): void };
  }
}

/** Wakes the reminder timer, if it runs, so it sleeps until the new next due row. */
export function rearmReminders(): void {
  container.reminderTimer?.rearm();
}

/** Rows the timer handles: pending with a next try time. `dueReminders` and `nextReminderAt` agree. */
const waiting = and(eq(reminders.status, 'pending'), isNotNull(reminders.nextTryAt));

/**
 * Saves a reminder due `delayMs` after `now`, unless the user already has the most pending ones.
 * The count and the insert share one transaction. Bounds on the delay, interval and text are the
 * callers' (the commands check them); this only refuses a row that breaks the table's own rules.
 */
export function createReminder(
  db: DbOrTx,
  input: NewReminder,
  now: number,
): { ok: true; reminder: Reminder } | { ok: false; reason: 'cap' } {
  const inChannel = input.target === 'channel';
  if (inChannel !== (input.guildId !== null) || inChannel !== (input.channelId !== null)) {
    throw new Error('A channel reminder needs a guild and channel; a DM reminder has neither');
  }
  if (input.text === '' && input.sourceUrl === null) {
    throw new Error('A reminder without text needs a source link');
  }
  const result = db.transaction((tx) => {
    const pending =
      tx
        .select({ n: count() })
        .from(reminders)
        .where(and(eq(reminders.userId, input.userId), eq(reminders.status, 'pending')))
        .get()?.n ?? 0;
    if (pending >= reminderLimits.maxPendingPerUser) return { ok: false, reason: 'cap' } as const;
    const dueAt = now + input.delayMs;
    const reminder = tx
      .insert(reminders)
      .values({
        userId: input.userId,
        text: input.text,
        sourceUrl: input.sourceUrl,
        target: input.target,
        guildId: input.guildId,
        channelId: input.channelId,
        dueAt,
        nextTryAt: dueAt,
        intervalMs: input.intervalMs,
        createdAt: now,
      })
      .returning()
      .get();
    return { ok: true, reminder } as const;
  });
  if (result.ok) rearmReminders();
  return result;
}

/** The first `dueAt + k * intervalMs` (k at least 1) after `now`: missed occurrences are skipped. */
export function nextOccurrence(dueAt: number, intervalMs: number, now: number): number {
  const steps = Math.max(1, Math.floor((now - dueAt) / intervalMs) + 1);
  return dueAt + steps * intervalMs;
}

/** Pending rows to handle by `now`, the most overdue first. */
export function dueReminders(db: DbOrTx, now: number, limit: number): Reminder[] {
  return db
    .select()
    .from(reminders)
    .where(and(waiting, lte(reminders.nextTryAt, now)))
    .orderBy(asc(reminders.nextTryAt), asc(reminders.id))
    .limit(limit)
    .all();
}

/** When the timer next has a row to handle, or undefined when none is pending. */
export function nextReminderAt(db: DbOrTx): number | undefined {
  return (
    db
      .select({ at: min(reminders.nextTryAt) })
      .from(reminders)
      .where(waiting)
      .get()?.at ?? undefined
  );
}

/**
 * Moves a due row so the timer cannot pick it again, before anything is sent: a one-off becomes
 * delivered, a recurring row moves to its next occurrence. Matches the row as it was read, so a
 * row cancelled, snoozed or claimed since gives null.
 */
export function claimReminder(db: DbOrTx, row: Reminder, now: number): Reminder | null {
  if (row.nextTryAt === null) return null;
  const set =
    row.intervalMs === null
      ? { status: 'delivered' as const, firedAt: now, nextTryAt: null }
      : (() => {
          const next = nextOccurrence(row.dueAt, row.intervalMs, now);
          return { dueAt: next, nextTryAt: next, firedAt: now, tries: 0 };
        })();
  return (
    db
      .update(reminders)
      .set(set)
      .where(
        and(
          eq(reminders.id, row.id),
          eq(reminders.status, 'pending'),
          eq(reminders.nextTryAt, row.nextTryAt),
        ),
      )
      .returning()
      .get() ?? null
  );
}

/**
 * Matches a row only while it is still exactly as `claimReminder` left it, so a cancel, snooze or
 * other change made during the send is never overwritten.
 */
function stillClaimed(claimed: Reminder) {
  return and(
    eq(reminders.id, claimed.id),
    eq(reminders.status, claimed.status),
    eq(reminders.dueAt, claimed.dueAt),
    claimed.nextTryAt === null
      ? isNull(reminders.nextTryAt)
      : eq(reminders.nextTryAt, claimed.nextTryAt),
    claimed.firedAt === null ? isNull(reminders.firedAt) : eq(reminders.firedAt, claimed.firedAt),
  );
}

/**
 * Reverts a claim after a transient failure: the row is pending again at its original `due_at`
 * and tried after a doubling wait. Once it used its tries, a one-off fails, and a recurring row
 * skips this occurrence: it is pending at its next one after `now` with its tries reset, so an
 * outage never stops it. `original` is the row before the claim, `claimed` the row
 * `claimReminder` returned; nothing changes if the row moved since.
 */
export function retryReminder(
  db: DbOrTx,
  original: Reminder,
  claimed: Reminder,
  now: number,
): void {
  const tries = original.tries + 1;
  const set = (() => {
    if (tries < reminderLimits.maxTries) {
      return {
        status: 'pending' as const,
        dueAt: original.dueAt,
        nextTryAt: now + reminderLimits.retryMs * 2 ** original.tries,
        tries,
        firedAt: original.firedAt,
      };
    }
    if (original.intervalMs === null) {
      return {
        status: 'failed' as const,
        dueAt: original.dueAt,
        nextTryAt: null,
        tries,
        firedAt: now,
      };
    }
    const next = nextOccurrence(original.dueAt, original.intervalMs, now);
    return {
      status: 'pending' as const,
      dueAt: next,
      nextTryAt: next,
      tries: 0,
      firedAt: original.firedAt,
    };
  })();
  db.update(reminders).set(set).where(stillClaimed(claimed)).run();
}

/**
 * Ends a claimed row for good: a terminal failure, or the last fire of a recurring reminder.
 * Nothing changes if the row moved since the claim.
 */
export function failReminder(db: DbOrTx, claimed: Reminder, now: number): void {
  db.update(reminders)
    .set({ status: 'failed', nextTryAt: null, firedAt: now })
    .where(stillClaimed(claimed))
    .run();
}

/** A user's pending reminders, soonest first. */
export function pendingReminders(db: DbOrTx, userId: string): Reminder[] {
  return db
    .select()
    .from(reminders)
    .where(and(eq(reminders.userId, userId), eq(reminders.status, 'pending')))
    .orderBy(asc(reminders.dueAt), asc(reminders.id))
    .all();
}

/**
 * The user's reminders that `cancelReminder` can delete (pending, then delivered), soonest first,
 * at most `limit`: the choices of `/remind cancel`.
 */
export function cancellableReminders(db: DbOrTx, userId: string, limit: number): Reminder[] {
  return db
    .select()
    .from(reminders)
    .where(and(eq(reminders.userId, userId), inArray(reminders.status, ['pending', 'delivered'])))
    .orderBy(desc(eq(reminders.status, 'pending')), asc(reminders.dueAt), asc(reminders.id))
    .limit(limit)
    .all();
}

/** One of the user's reminders; someone else's ID reads the same as a missing one. */
export function ownReminder(db: DbOrTx, userId: string, id: number): Reminder | undefined {
  return db
    .select()
    .from(reminders)
    .where(and(eq(reminders.id, id), eq(reminders.userId, userId)))
    .get();
}

/**
 * Snoozes a delivered one-off: pending again, due `ms` after `now`, with its tries reset. Only the
 * owner's delivered one-off qualifies, and the pending cap is checked in the same transaction.
 */
export function snoozeReminder(
  db: DbOrTx,
  userId: string,
  id: number,
  ms: number,
  now: number,
): 'ok' | 'cap' | 'gone' | 'not-yours' | 'not-snoozable' {
  const result = db.transaction((tx) => {
    const row = tx.select().from(reminders).where(eq(reminders.id, id)).get();
    if (!row) return 'gone' as const;
    if (row.userId !== userId) return 'not-yours' as const;
    if (row.status !== 'delivered' || row.intervalMs !== null) return 'not-snoozable' as const;
    const pending =
      tx
        .select({ n: count() })
        .from(reminders)
        .where(and(eq(reminders.userId, userId), eq(reminders.status, 'pending')))
        .get()?.n ?? 0;
    if (pending >= reminderLimits.maxPendingPerUser) return 'cap' as const;
    tx.update(reminders)
      .set({ status: 'pending', dueAt: now + ms, nextTryAt: now + ms, tries: 0 })
      .where(and(eq(reminders.id, id), eq(reminders.status, 'delivered')))
      .run();
    return 'ok' as const;
  });
  if (result === 'ok') rearmReminders();
  return result;
}

/** Deletes the user's pending or delivered reminder. False when there is none of theirs. */
export function cancelReminder(db: DbOrTx, userId: string, id: number): boolean {
  const { changes } = db
    .delete(reminders)
    .where(
      and(
        eq(reminders.id, id),
        eq(reminders.userId, userId),
        inArray(reminders.status, ['pending', 'delivered']),
      ),
    )
    .run();
  if (changes === 0) return false;
  rearmReminders();
  return true;
}

/** Deletes delivered and failed rows older than the keep time. Returns how many. */
export function pruneReminders(db: DbOrTx, now: number): number {
  return db
    .delete(reminders)
    .where(
      and(
        inArray(reminders.status, ['delivered', 'failed']),
        lt(
          sql`coalesce(${reminders.firedAt}, ${reminders.dueAt})`,
          now - reminderLimits.keepDeliveredMs,
        ),
      ),
    )
    .run().changes;
}
