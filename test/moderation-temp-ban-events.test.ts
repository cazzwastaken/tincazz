import { container } from '@sapphire/framework';
import { AuditLogEvent, type ClientUser, Events, SnowflakeUtil } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { reserveCase } from '../src/features/moderation/cases.js';
import { startTempBanTimer } from '../src/features/moderation/temp-ban-timer.js';
import { getTempBan, setTempBan } from '../src/features/moderation/temp-bans.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

const guildId = '100000000000000001';
const userId = '100000000000000003';
const botId = '100000000000000004';
const staffId = '100000000000000002';
const t0 = 1_800_000_000_000;
const hour = 3_600_000;

describe('timed bans and bans made outside Tincazz', () => {
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  beforeEach(() => {
    container.db = testDatabase();
    client.user = { id: botId } as ClientUser;
    timedBan(t0 - 2 * hour);
  });

  /** A staff ban case made at `createdAt` and the expiry it set. */
  function timedBan(createdAt: number) {
    const { entry } = reserveCase(container.db, {
      guildId,
      interactionId: `ban-${createdAt}`,
      actorId: staffId,
      targetId: userId,
      action: 'ban',
      reason: 'Raid',
      createdAt,
      expiresAt: t0,
      status: 'applied',
    });
    setTempBan(container.db, { guildId, userId, caseId: entry.id, expiresAt: t0, banReason: null });
    return entry;
  }

  afterEach(() => {
    vi.useRealTimers();
    closeDatabase(container.db);
  });

  /** An audit entry made at `at` (its ID's time), by default an hour before t0. */
  const audit = (action: AuditLogEvent, executor: string | null, target = userId, at = t0 - hour) =>
    client.emit(Events.Raw, {
      t: 'GUILD_AUDIT_LOG_ENTRY_CREATE',
      d: {
        guild_id: guildId,
        id: SnowflakeUtil.generate({ timestamp: at }).toString(),
        action_type: action,
        user_id: executor,
        target_id: target,
        reason: 'private',
      },
    } as never);
  const row = () => getTempBan(container.db, guildId, userId);

  it("ignores the bot's own entries, unrelated actions and other users", () => {
    audit(AuditLogEvent.MemberBanRemove, botId);
    audit(AuditLogEvent.MemberBanAdd, botId);
    audit(AuditLogEvent.MemberKick, staffId);
    audit(AuditLogEvent.MemberBanRemove, null);
    audit(AuditLogEvent.MemberBanRemove, staffId, '100000000000000009');
    expect(row()).toBeDefined();
  });

  it('forgets the timed ban when someone else lifts it', () => {
    audit(AuditLogEvent.MemberBanRemove, staffId);
    expect(row()).toBeUndefined();
  });

  it('keeps a timed ban set after the entry, which arrived late', () => {
    // Someone lifted the old ban, then staff banned again with /ban before the event arrived.
    const ban = timedBan(t0 - hour + 1);
    audit(AuditLogEvent.MemberBanRemove, staffId, userId, t0 - hour);
    expect(row()).toMatchObject({ caseId: ban.id });
    // An entry from after that case still forgets it.
    audit(AuditLogEvent.MemberBanAdd, staffId, userId, t0 - hour + 2);
    expect(row()).toBeUndefined();
  });

  it('forgets the timed ban when someone else bans the user again, so it is never lifted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(t0 - hour);
    const remove = vi.fn();
    const fetch = vi.fn(async () => ({ reason: null }));
    const fake = {
      user: { id: botId },
      guilds: { cache: new Map([[guildId, { available: true, bans: { fetch, remove } }]]) },
    };
    const stop = startTempBanTimer(fake as never);
    try {
      audit(AuditLogEvent.MemberBanAdd, '100000000000000077', userId, t0 - hour);
      expect(row()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2 * hour);
      expect(fetch).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      // With nothing left, the timer sleeps without a timeout.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      stop();
    }
  });
});
