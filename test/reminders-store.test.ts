import { container } from '@sapphire/framework';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { reminders } from '../src/db/schema.js';
import { purgeGuild } from '../src/features/guilds/index.js';
import {
  cancelReminder,
  claimReminder,
  createReminder,
  dueReminders,
  failReminder,
  type NewReminder,
  nextOccurrence,
  nextReminderAt,
  ownReminder,
  pendingReminders,
  pruneReminders,
  type Reminder,
  reminderLimits,
  retryReminder,
} from '../src/features/reminders/index.js';

const hour = 3_600_000;
const day = 24 * hour;
const now = 1_000 * day;

const dm = (overrides: Partial<NewReminder> = {}): NewReminder => ({
  userId: '7',
  text: 'stretch',
  sourceUrl: null,
  target: 'dm',
  guildId: null,
  channelId: null,
  delayMs: hour,
  intervalMs: null,
  ...overrides,
});

const inChannel = (overrides: Partial<NewReminder> = {}): NewReminder =>
  dm({ target: 'channel', guildId: '1', channelId: '2', ...overrides });

function create(input: NewReminder, at = now): Reminder {
  const result = createReminder(container.db, input, at);
  if (!result.ok) throw new Error('expected a reminder');
  return result.reminder;
}

const row = (id: number) => container.db.select().from(reminders).where(eq(reminders.id, id)).get();

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
  container.reminderTimer = undefined;
});

describe('createReminder', () => {
  it('stores a pending row due after the delay', () => {
    const reminder = create(dm());
    expect(reminder).toMatchObject({
      status: 'pending',
      dueAt: now + hour,
      nextTryAt: now + hour,
      createdAt: now,
      tries: 0,
      firedAt: null,
    });
  });

  it('refuses the 26th pending reminder of one user, not counting delivered ones', () => {
    for (let i = 0; i < reminderLimits.maxPendingPerUser; i++) create(dm());
    expect(createReminder(container.db, dm(), now)).toEqual({ ok: false, reason: 'cap' });
    // Another user is not affected.
    expect(createReminder(container.db, dm({ userId: '8' }), now).ok).toBe(true);
    const first = row(1) as Reminder;
    expect(claimReminder(container.db, first, now + 2 * hour)?.status).toBe('delivered');
    expect(createReminder(container.db, dm(), now).ok).toBe(true);
  });

  it('rejects a target that does not match the guild and channel', () => {
    expect(() => createReminder(container.db, dm({ guildId: '1' }), now)).toThrow();
    expect(() => createReminder(container.db, dm({ channelId: '2' }), now)).toThrow();
    expect(() => createReminder(container.db, inChannel({ channelId: null }), now)).toThrow();
    expect(() => createReminder(container.db, inChannel({ guildId: null }), now)).toThrow();
  });

  it('allows empty text only with a source link', () => {
    expect(() => createReminder(container.db, dm({ text: '' }), now)).toThrow();
    expect(
      createReminder(container.db, dm({ text: '', sourceUrl: 'https://discord.com/x' }), now).ok,
    ).toBe(true);
  });

  it('rearms the timer', () => {
    const rearm = vi.fn();
    container.reminderTimer = { rearm, stop: vi.fn() };
    create(dm());
    expect(rearm).toHaveBeenCalledTimes(1);
  });

  it('never reuses an ID after a delete', () => {
    create(dm());
    expect(cancelReminder(container.db, '7', 1)).toBe(true);
    expect(create(dm()).id).toBe(2);
  });
});

describe('nextOccurrence', () => {
  it('skips missed occurrences', () => {
    expect(nextOccurrence(0, hour, 72 * hour + 5)).toBe(73 * hour);
    expect(nextOccurrence(0, 10, 5)).toBe(10);
    // Exactly on an occurrence: the next one, never now.
    expect(nextOccurrence(0, 10, 20)).toBe(30);
  });
});

describe('due rows', () => {
  it('lists pending rows due now and the next time', () => {
    create(dm({ delayMs: 2 * hour }));
    create(dm({ delayMs: hour }));
    expect(nextReminderAt(container.db)).toBe(now + hour);
    expect(dueReminders(container.db, now + hour, 10).map((r) => r.id)).toEqual([2]);
    expect(dueReminders(container.db, now + 2 * hour, 10).map((r) => r.id)).toEqual([2, 1]);
    expect(dueReminders(container.db, now + 2 * hour, 1).map((r) => r.id)).toEqual([2]);
  });

  it('has no next time without pending rows', () => {
    expect(nextReminderAt(container.db)).toBeUndefined();
    const reminder = create(dm());
    claimReminder(container.db, reminder, now + hour);
    expect(nextReminderAt(container.db)).toBeUndefined();
  });
});

describe('claimReminder', () => {
  it('claims a row once', () => {
    const reminder = create(dm());
    expect(claimReminder(container.db, reminder, now + hour)).not.toBeNull();
    expect(claimReminder(container.db, reminder, now + hour)).toBeNull();
  });

  it('gives null after a cancel', () => {
    const reminder = create(dm());
    expect(cancelReminder(container.db, '7', reminder.id)).toBe(true);
    expect(claimReminder(container.db, reminder, now + hour)).toBeNull();
  });

  it('marks a one-off delivered', () => {
    const reminder = create(dm());
    const claimed = claimReminder(container.db, reminder, now + hour + 5);
    expect(claimed).toMatchObject({
      status: 'delivered',
      firedAt: now + hour + 5,
      nextTryAt: null,
      dueAt: now + hour,
    });
    expect(row(reminder.id)).toEqual(claimed);
  });

  it('advances a recurring row and keeps it pending', () => {
    const reminder = create(dm({ intervalMs: hour }));
    const at = now + 4 * hour + 5;
    const claimed = claimReminder(container.db, reminder, at);
    expect(claimed).toMatchObject({
      status: 'pending',
      dueAt: now + 5 * hour,
      nextTryAt: now + 5 * hour,
      firedAt: at,
      tries: 0,
    });
  });
});

describe('retryReminder', () => {
  it('backs off with doubling waits, keeps due_at and fails at the fifth', () => {
    const reminder = create(dm());
    let original = reminder;
    let at = now + hour;
    const waits: number[] = [];
    for (let attempt = 1; attempt <= reminderLimits.maxTries; attempt++) {
      const claimed = claimReminder(container.db, original, at) as Reminder;
      expect(claimed).not.toBeNull();
      retryReminder(container.db, original, claimed, at);
      const after = row(reminder.id) as Reminder;
      expect(after.dueAt).toBe(reminder.dueAt);
      expect(after.tries).toBe(attempt);
      if (attempt < reminderLimits.maxTries) {
        expect(after.status).toBe('pending');
        waits.push((after.nextTryAt as number) - at);
        at = after.nextTryAt as number;
      } else {
        expect(after).toMatchObject({ status: 'failed', nextTryAt: null });
      }
      original = after;
    }
    expect(waits.slice(0, 2)).toEqual([60_000, 120_000]);
  });

  it('restores a recurring row to the missed occurrence', () => {
    const reminder = create(dm({ intervalMs: hour }));
    const claimed = claimReminder(container.db, reminder, now + hour) as Reminder;
    retryReminder(container.db, reminder, claimed, now + hour);
    expect(row(reminder.id)).toMatchObject({
      status: 'pending',
      dueAt: now + hour,
      nextTryAt: now + hour + 60_000,
      tries: 1,
    });
  });

  it('skips the fire of a recurring row at the last try and keeps it going', () => {
    const reminder = create(dm({ intervalMs: hour }));
    let original = reminder;
    let at = now + hour;
    for (let attempt = 1; attempt < reminderLimits.maxTries; attempt++) {
      const claimed = claimReminder(container.db, original, at) as Reminder;
      retryReminder(container.db, original, claimed, at);
      original = row(reminder.id) as Reminder;
      at = original.nextTryAt as number;
    }
    expect(original).toMatchObject({ dueAt: now + hour, tries: reminderLimits.maxTries - 1 });
    const claimed = claimReminder(container.db, original, at) as Reminder;
    retryReminder(container.db, original, claimed, at);
    const next = nextOccurrence(now + hour, hour, at);
    expect(next).toBeGreaterThan(at);
    expect(row(reminder.id)).toMatchObject({
      status: 'pending',
      dueAt: next,
      nextTryAt: next,
      tries: 0,
      firedAt: null,
    });
  });

  it('does not skip a recurring row changed after its last claim', () => {
    const reminder = create(dm({ intervalMs: hour }));
    const worn = { ...reminder, tries: reminderLimits.maxTries - 1 };
    container.db
      .update(reminders)
      .set({ tries: worn.tries })
      .where(eq(reminders.id, worn.id))
      .run();
    const claimed = claimReminder(container.db, worn, now + hour) as Reminder;
    expect(cancelReminder(container.db, '7', reminder.id)).toBe(true);
    retryReminder(container.db, worn, claimed, now + hour);
    expect(row(reminder.id)).toBeUndefined();
  });

  it('leaves a row changed after the claim alone', () => {
    const reminder = create(dm());
    const claimed = claimReminder(container.db, reminder, now + hour) as Reminder;
    // A snooze-like change while the send was in flight.
    const changed = {
      status: 'pending' as const,
      dueAt: now + 3 * hour,
      nextTryAt: now + 3 * hour,
    };
    container.db.update(reminders).set(changed).where(eq(reminders.id, reminder.id)).run();
    retryReminder(container.db, reminder, claimed, now + hour);
    expect(row(reminder.id)).toMatchObject({ ...changed, tries: 0 });
    failReminder(container.db, claimed, now + hour);
    expect(row(reminder.id)).toMatchObject({ ...changed, tries: 0 });
  });

  it('does not bring back a row cancelled after the claim', () => {
    const reminder = create(dm());
    const claimed = claimReminder(container.db, reminder, now + hour) as Reminder;
    expect(cancelReminder(container.db, '7', reminder.id)).toBe(true);
    retryReminder(container.db, reminder, claimed, now + hour);
    expect(row(reminder.id)).toBeUndefined();
  });
});

describe('failReminder', () => {
  it('fails a claimed recurring row', () => {
    const reminder = create(dm({ intervalMs: hour }));
    const claimed = claimReminder(container.db, reminder, now + hour) as Reminder;
    failReminder(container.db, claimed, now + hour);
    expect(row(reminder.id)).toMatchObject({ status: 'failed', nextTryAt: null });
  });
});

describe('own rows', () => {
  it('lists pending rows soonest first and finds own rows only', () => {
    create(dm({ delayMs: 2 * hour }));
    create(dm({ delayMs: hour }));
    create(dm({ userId: '8' }));
    expect(pendingReminders(container.db, '7').map((r) => r.id)).toEqual([2, 1]);
    expect(ownReminder(container.db, '7', 1)?.id).toBe(1);
    expect(ownReminder(container.db, '7', 3)).toBeUndefined();
  });

  it("does not cancel another user's reminder", () => {
    const reminder = create(dm());
    expect(cancelReminder(container.db, '8', reminder.id)).toBe(false);
    expect(row(reminder.id)).toBeDefined();
  });

  it('cancels a delivered row but not a failed one', () => {
    const a = create(dm());
    claimReminder(container.db, a, now + hour);
    expect(cancelReminder(container.db, '7', a.id)).toBe(true);
    const b = create(dm());
    container.db.update(reminders).set({ status: 'failed' }).where(eq(reminders.id, b.id)).run();
    expect(cancelReminder(container.db, '7', b.id)).toBe(false);
  });
});

describe('pruneReminders', () => {
  it('removes delivered rows older than the keep time and keeps pending ones', () => {
    const old = create(dm());
    claimReminder(container.db, old, now + hour);
    const kept = create(dm());
    const later = now + hour + reminderLimits.keepDeliveredMs;
    expect(pruneReminders(container.db, later)).toBe(0);
    expect(pruneReminders(container.db, later + 1)).toBe(1);
    expect(row(old.id)).toBeUndefined();
    expect(row(kept.id)).toBeDefined();
  });
});

describe('purgeGuild', () => {
  it("removes the guild's channel reminders and keeps DM reminders", () => {
    const channel = create(inChannel());
    const other = create(inChannel({ guildId: '9' }));
    const direct = create(dm());
    purgeGuild(container.db, '1');
    expect(row(channel.id)).toBeUndefined();
    expect(row(other.id)).toBeDefined();
    expect(row(direct.id)).toMatchObject({ guildId: null, channelId: null });
  });
});
