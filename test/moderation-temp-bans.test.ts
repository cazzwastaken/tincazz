import { EventEmitter, once } from 'node:events';
import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  DiscordAPIError,
  HTTPError,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  Routes,
  SnowflakeUtil,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import type { ModEvent } from '../src/features/logs/events.js';
import { logMod } from '../src/features/logs/send.js';
import {
  auditReason,
  caseByInteraction,
  listCases,
  reserveCase,
} from '../src/features/moderation/cases.js';
import { lockMember, unlockMember } from '../src/features/moderation/member-locks.js';
import { logRecoveredCases, recoverPendingCases } from '../src/features/moderation/recovery.js';
import { moderationRequest } from '../src/features/moderation/rest.js';
import {
  startTempBanTimer,
  tempBanTimerLimits,
} from '../src/features/moderation/temp-ban-timer.js';
import {
  getTempBan,
  onBanAudit,
  removeTempBan,
  setTempBan,
} from '../src/features/moderation/temp-bans.js';
import { testDatabase } from './support/db.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => undefined),
  logConfig: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const guildId = '100000000000000001';
const staffId = '100000000000000002';
const userId = '100000000000000003';
const otherId = '100000000000000009';
const botId = '100000000000000004';
const minute = 60_000;
const hour = 60 * minute;
const t0 = 1_800_000_000_000;

function apiError(code: RESTJSONErrorCodes, status: number) {
  return new DiscordAPIError({ code, message: 'Test' }, code, status, 'GET', '/test', {});
}

let guild: {
  id: string;
  available: boolean;
  members: { me: { permissions: PermissionsBitField } | null };
  fetchAuditLogs: ReturnType<typeof vi.fn>;
  bans: { fetch: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
};
let client: { user: { id: string }; guilds: { cache: Map<string, unknown> } };
let stop: (() => void) | undefined;
/** The reason Discord holds for each banned user. */
let bans: Map<string, string | null>;

/** A staff ban case with its expiry, as `/ban duration` saves them. */
function timedBan(target: string, expiresAt: number, createdAt = t0 - 2 * hour) {
  const { entry } = reserveCase(container.db, {
    guildId,
    interactionId: `ban-${target}-${expiresAt}`,
    actorId: staffId,
    targetId: target,
    action: 'ban',
    reason: 'Raid',
    createdAt,
    expiresAt,
    status: 'applied',
  });
  const banReason = auditReason(entry);
  bans.set(target, banReason);
  const writtenAt = entry.createdAt + 1;
  setTempBan(container.db, {
    guildId,
    userId: target,
    caseId: entry.id,
    expiresAt,
    banReason,
    provenance: 'written',
    auditSince: writtenAt,
    confirmedAt: writtenAt + 1,
  });
  return entry;
}

const start = () => {
  stop = startTempBanTimer(client as never);
};
const cases = (target = userId) => listCases(container.db, guildId, target);
const modEvents = () => vi.mocked(logMod).mock.calls.map(([, event]) => event as ModEvent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(t0);
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  container.moderationMemberLocks = undefined;
  vi.mocked(logMod).mockClear();
  bans = new Map();
  guild = {
    id: guildId,
    available: true,
    members: { me: { permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers) } },
    fetchAuditLogs: vi.fn(async () => ({ entries: new Map() })),
    bans: {
      fetch: vi.fn(async ({ user }: { user: string }) => {
        if (!bans.has(user)) throw apiError(RESTJSONErrorCodes.UnknownBan, 404);
        return { user: { id: user }, reason: bans.get(user) };
      }),
      remove: vi.fn(async (user: string) => {
        bans.delete(user);
      }),
    },
  };
  client = { user: { id: botId }, guilds: { cache: new Map([[guildId, guild]]) } };
});

afterEach(() => {
  stop?.();
  stop = undefined;
  closeDatabase(container.db);
  vi.useRealTimers();
});

/** A ban someone else made, which staff gave an end with `/ban duration` at `createdAt`. */
function takenOver(
  target: string,
  reason: string | null,
  createdAt = t0 - 2 * hour,
  provenance: 'adopted' | 'old-adopted' | 'legacy' = 'adopted',
) {
  const { entry } = reserveCase(container.db, {
    guildId,
    interactionId: SnowflakeUtil.generate({ timestamp: createdAt }).toString(),
    actorId: staffId,
    targetId: target,
    action: 'ban',
    reason: 'Ends it',
    createdAt,
    expiresAt: t0,
    status: 'applied',
  });
  bans.set(target, reason);
  setTempBan(container.db, {
    guildId,
    userId: target,
    caseId: entry.id,
    expiresAt: t0,
    banReason: reason,
    provenance: provenance === 'legacy' ? 'legacy' : 'adopted',
    auditSince: provenance === 'legacy' ? null : createdAt,
    confirmedAt: provenance === 'adopted' ? createdAt : null,
  });
  return entry;
}

/** Audit log ban entries, newest first, as `fetchAuditLogs` pages them. */
function auditBans(
  entries: {
    id: string;
    targetId: string;
    executorId: string;
    at: number;
    reason?: string | null;
  }[],
) {
  guild.fetchAuditLogs.mockImplementation(async () => ({
    entries: new Map(
      entries.map(({ at, ...entry }) => [entry.id, { ...entry, createdTimestamp: at }]),
    ),
  }));
}

const canReadAudit = () => {
  guild.members.me = {
    permissions: new PermissionsBitField(
      PermissionFlagsBits.BanMembers | PermissionFlagsBits.ViewAuditLog,
    ),
  };
};

describe('timed ban expiry', () => {
  it('catches up on bans that ended while the bot was off, paced, as automatic unbans', async () => {
    const first = timedBan(userId, t0 - hour);
    const second = timedBan(otherId, t0 - minute);
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.remove).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.gapMs);
    expect(guild.bans.remove).toHaveBeenCalledTimes(2);

    const unban = caseByInteraction(container.db, guildId, `expire:${first.id}`);
    expect(unban).toMatchObject({
      action: 'unban',
      actorId: botId,
      targetId: userId,
      relatedCaseId: first.id,
      status: 'applied',
    });
    expect(guild.bans.remove).toHaveBeenCalledWith(
      userId,
      expect.stringContaining('Tincazz case #'),
    );
    expect(caseByInteraction(container.db, guildId, `expire:${second.id}`)?.status).toBe('applied');
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(getTempBan(container.db, guildId, otherId)).toBeUndefined();
    expect(modEvents()).toEqual([
      expect.objectContaining({ type: 'case', automatic: true }),
      expect.objectContaining({ type: 'case', automatic: true }),
    ]);
    expect(modEvents()[0]).not.toHaveProperty('outcome');
  });

  it('sleeps at most an hour at a time and wakes for a ban set while it sleeps', async () => {
    timedBan(userId, t0 + 3 * hour);
    start();
    await vi.advanceTimersByTimeAsync(hour);
    expect(guild.bans.fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    // A shorter ban set later re-arms the timer for its own end.
    timedBan(otherId, t0 + hour + 10 * minute);
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(guild.bans.remove).toHaveBeenCalledExactlyOnceWith(otherId, expect.any(String));
    await vi.advanceTimersByTimeAsync(2 * hour);
    expect(guild.bans.remove).toHaveBeenLastCalledWith(userId, expect.any(String));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never replays an unban cut off by a restart', async () => {
    const ban = timedBan(userId, t0 - minute);
    // The last run reserved the unban, then the process died before Discord answered.
    reserveCase(container.db, {
      guildId,
      interactionId: `expire:${ban.id}`,
      actorId: botId,
      targetId: userId,
      action: 'unban',
      reason: 'x',
      relatedCaseId: ban.id,
      createdAt: t0 - minute,
    });
    const recovered = recoverPendingCases(container.db);
    expect(recovered).toMatchObject([{ status: 'unknown', interactionId: `expire:${ban.id}` }]);
    await logRecoveredCases(recovered, 0);
    expect(modEvents()).toEqual([
      expect.objectContaining({ automatic: true, outcome: { kind: 'restarted' } }),
    ]);
    start();
    await vi.advanceTimersByTimeAsync(hour);
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(guild.bans.fetch).not.toHaveBeenCalled();
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(cases().filter(({ action }) => action === 'unban')).toHaveLength(1);
  });

  it('retries in 5 minutes when the ban cannot be read, or the server is unavailable', async () => {
    timedBan(userId, t0);
    guild.bans.fetch.mockRejectedValueOnce(new HTTPError(503, 'Unavailable', 'GET', '/x', {}));
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.fetch).toHaveBeenCalledOnce();
    expect(getTempBan(container.db, guildId, userId)?.nextAttemptAt).toBe(
      t0 + tempBanTimerLimits.retryMs,
    );
    guild.available = false;
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.retryMs);
    expect(guild.bans.fetch).toHaveBeenCalledOnce();
    // Removed from the server: still kept, for when it comes back or the data is purged.
    client.guilds.cache.delete(guildId);
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.retryMs);
    expect(getTempBan(container.db, guildId, userId)).toBeDefined();
    client.guilds.cache.set(guildId, guild);
    guild.available = true;
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.retryMs);
    expect(guild.bans.remove).toHaveBeenCalledOnce();
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(cases()[0]).toMatchObject({ action: 'unban', status: 'applied' });
  });

  it('lifts other due bans at once while one cannot be read or throws', async () => {
    const otherGuildId = '100000000000000011';
    // Due first, and failing in two different ways.
    timedBan(userId, t0 - hour);
    setTempBan(container.db, {
      guildId: otherGuildId,
      userId,
      caseId: 1,
      expiresAt: t0 - hour,
      banReason: null,
    });
    timedBan(otherId, t0);
    guild.bans.fetch.mockRejectedValueOnce(new HTTPError(503, 'Unavailable', 'GET', '/x', {}));
    client.guilds.cache.set(otherGuildId, {
      get available(): boolean {
        throw new Error('broken cache');
      },
    });
    start();
    await vi.advanceTimersByTimeAsync(0);
    // No pause after the rows that failed: the healthy one is lifted in the same wake.
    expect(guild.bans.remove).toHaveBeenCalledExactlyOnceWith(otherId, expect.any(String));
    expect(getTempBan(container.db, guildId, userId)?.nextAttemptAt).toBe(
      t0 + tempBanTimerLimits.retryMs,
    );
    expect(getTempBan(container.db, otherGuildId, userId)?.nextAttemptAt).toBe(
      t0 + tempBanTimerLimits.retryMs,
    );
    // And the failures do not hold back a ban that ends before their retry.
    timedBan('100000000000000012', t0 + minute);
    await vi.advanceTimersByTimeAsync(minute);
    expect(guild.bans.remove).toHaveBeenLastCalledWith('100000000000000012', expect.any(String));
  });

  it('without Ban Members, keeps the bans, tells staff once and tries again much later', async () => {
    const first = timedBan(userId, t0);
    timedBan(otherId, t0);
    guild.members.me = { permissions: new PermissionsBitField(0n) };
    start();
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.gapMs);
    // Nothing is asked: Discord would only refuse, and refusals count against the bot.
    expect(guild.bans.fetch).not.toHaveBeenCalled();
    expect(getTempBan(container.db, guildId, userId)).toMatchObject({
      caseId: first.id,
      blockedAt: t0,
      nextAttemptAt: t0 + tempBanTimerLimits.blockedRetryMs,
    });
    expect(modEvents()).toEqual([
      { type: 'temp_ban_blocked', waiting: 2, retryAt: t0 + tempBanTimerLimits.blockedRetryMs },
    ]);
    // Still missing on the next try, and after a restart: no second card.
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.blockedRetryMs);
    stop?.();
    start();
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.blockedRetryMs);
    expect(modEvents()).toHaveLength(1);
    expect(getTempBan(container.db, guildId, otherId)).toBeDefined();
    // Granted again: the next try lifts both.
    guild.members.me = { permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers) };
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.blockedRetryMs + 1_000);
    expect(guild.bans.remove).toHaveBeenCalledTimes(2);
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(getTempBan(container.db, guildId, otherId)).toBeUndefined();
  });

  it('treats a refused read like a missing permission, and starts over once one is read', async () => {
    timedBan(userId, t0);
    guild.bans.fetch.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(modEvents()).toEqual([
      expect.objectContaining({ type: 'temp_ban_blocked', waiting: 1 }),
    ]);
    expect(getTempBan(container.db, guildId, userId)?.nextAttemptAt).toBe(
      t0 + tempBanTimerLimits.blockedRetryMs,
    );
    // A newer ban ends and is read fine: the blocked one is tried again at once.
    timedBan(otherId, t0 + minute);
    await vi.advanceTimersByTimeAsync(minute + tempBanTimerLimits.gapMs);
    expect(guild.bans.remove).toHaveBeenCalledTimes(2);
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    // A later refusal is a new episode, so staff are told again.
    timedBan(userId, t0 + 2 * minute);
    guild.bans.fetch.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    await vi.advanceTimersByTimeAsync(minute);
    expect(modEvents().filter(({ type }) => type === 'temp_ban_blocked')).toHaveLength(2);
  });

  it('waits for a staff action on the same user, and does nothing after a staff unban', async () => {
    timedBan(userId, t0);
    lockMember(guildId, userId);
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.fetch).not.toHaveBeenCalled();
    // Staff lift the ban themselves, which forgets the expiry, then release the guard.
    bans.delete(userId);
    removeTempBan(container.db, guildId, userId);
    unlockMember(guildId, userId);
    await vi.advanceTimersByTimeAsync(tempBanTimerLimits.busyRetryMs + hour);
    expect(guild.bans.fetch).not.toHaveBeenCalled();
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(cases().map(({ action }) => action)).toEqual(['ban']);
  });

  it('does not lift a replacement if the old expiry was removed during its ban read', async () => {
    timedBan(userId, t0);
    guild.bans.fetch.mockImplementationOnce(async () => {
      const oldReason = bans.get(userId) ?? null;
      // While Discord's ban lookup is in flight, the raw audit listener forgets the old expiry.
      bans.set(userId, 'Replaced outside Tincazz');
      removeTempBan(container.db, guildId, userId);
      return { reason: oldReason };
    });
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.fetch).toHaveBeenCalledOnce();
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(cases().map(({ action }) => action)).toEqual(['ban']);
  });

  it('cancels a queued expiry on audit evidence of a same-reason replacement', async () => {
    const ban = timedBan(userId, t0);
    const discord = new EventEmitter();
    const received = once(discord, 'received');
    const release = once(discord, 'release');
    const transport = vi.fn().mockImplementationOnce(async () => {
      discord.emit('received');
      await release;
      return new Response(null, { status: 204 });
    });
    transport.mockResolvedValue(new Response(null, { status: 204 }));
    const rest = new REST({ makeRequest: moderationRequest(transport), offset: 0 }).setToken(
      'test',
    );
    const target = Routes.guildBan(guildId, userId);
    const first = rest.delete(target, { reason: 'Unrelated request already queued' });
    await received;
    guild.bans.remove.mockImplementation((_: string, reason: string) =>
      rest.delete(target, { reason }),
    );
    try {
      start();
      await vi.advanceTimersByTimeAsync(0);
      expect(guild.bans.remove).toHaveBeenCalledOnce();
      expect(caseByInteraction(container.db, guildId, `expire:${ban.id}`)?.status).toBe('pending');
      const replacementAt = t0 + 1;
      onBanAudit(
        container.db,
        {
          action_type: AuditLogEvent.MemberBanAdd,
          guild_id: guildId,
          id: SnowflakeUtil.generate({ timestamp: replacementAt }).toString(),
          target_id: userId,
          user_id: staffId,
          reason: auditReason(ban),
        },
        botId,
      );
      expect(getTempBan(container.db, guildId, userId)?.externalAuditAt).toBe(replacementAt);
    } finally {
      discord.emit('release');
      await first;
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(transport).toHaveBeenCalledOnce();
    expect(caseByInteraction(container.db, guildId, `expire:${ban.id}`)?.status).toBe('failed');
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(modEvents()).toContainEqual(
      expect.objectContaining({
        outcome: { kind: 'skipped', reason: expect.stringContaining('changed') },
      }),
    );
  });

  it('leaves a rate-limited expiry to staff without a second DELETE', async () => {
    const ban = timedBan(userId, t0);
    const transport = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { 'Retry-After': '0.001' } }),
      );
    transport.mockResolvedValue(new Response(null, { status: 204 }));
    const rest = new REST({ makeRequest: moderationRequest(transport), offset: 0 }).setToken(
      'test',
    );
    guild.bans.remove.mockImplementation((id: string, reason: string) =>
      rest.delete(Routes.guildBan(guildId, id), { reason }),
    );
    start();
    await vi.advanceTimersByTimeAsync(hour);
    expect(transport).toHaveBeenCalledOnce();
    expect(caseByInteraction(container.db, guildId, `expire:${ban.id}`)?.status).toBe('failed');
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(modEvents()).toContainEqual(
      expect.objectContaining({ outcome: { kind: 'refused', why: 'denied' } }),
    );
  });

  it('forgets a ban someone already lifted, without a case', async () => {
    timedBan(userId, t0);
    bans.delete(userId);
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(cases().map(({ action }) => action)).toEqual(['ban']);
    expect(modEvents()).toEqual([]);
  });

  it('leaves a ban that was replaced unseen in place and tells staff', async () => {
    const ban = timedBan(userId, t0);
    bans.set(userId, 'Banned for good by another bot');
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(modEvents()).toEqual([
      { type: 'temp_ban_kept', userId, caseId: ban.id, why: 'replaced' },
    ]);
  });

  it('keeps a taken-over ban when a later replacement copies the entire Tincazz reason', async () => {
    canReadAudit();
    const reason = `Tincazz case #13 (${staffId}): Raid`;
    const ban = takenOver(userId, reason);
    auditBans([
      { id: '3', targetId: otherId, executorId: staffId, at: t0 - 10 * minute },
      { id: '2', targetId: userId, executorId: staffId, at: t0 - hour, reason },
      { id: '1', targetId: userId, executorId: botId, at: t0 - 3 * hour, reason },
    ]);
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.fetchAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({ type: 22, limit: 100 }),
    );
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
    expect(modEvents()).toEqual([
      { type: 'temp_ban_kept', userId, caseId: ban.id, why: 'replaced' },
    ]);
  });

  it('lifts a taken-over ban when the audit log shows no newer ban', async () => {
    canReadAudit();
    takenOver(userId, null);
    auditBans([
      { id: '2', targetId: otherId, executorId: botId, at: t0 - hour },
      { id: '1', targetId: userId, executorId: staffId, at: t0 - 3 * hour },
    ]);
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.remove).toHaveBeenCalledOnce();
  });

  it.each([
    ['without View Audit Log', () => {}],
    [
      'when the audit log fails',
      () => {
        canReadAudit();
        guild.fetchAuditLogs.mockRejectedValue(new Error('socket hang up'));
      },
    ],
    [
      'when the ban was taken over longer ago than the audit log keeps',
      () => {
        canReadAudit();
        auditBans([]);
        return t0 - 46 * 24 * hour;
      },
    ],
  ] as const)(
    'leaves a taken-over ban even with an unchanged reason %s, and tells staff',
    async (_name, setUp) => {
      const createdAt = setUp() ?? undefined;
      const ban = takenOver(userId, 'Spam bot', createdAt);
      start();
      await vi.advanceTimersByTimeAsync(0);
      expect(guild.bans.remove).not.toHaveBeenCalled();
      expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
      expect(modEvents()).toEqual([
        { type: 'temp_ban_kept', userId, caseId: ban.id, why: 'unverifiable' },
      ]);
    },
  );

  it.each(['old-adopted', 'legacy'] as const)(
    'keeps an ambiguous %s ban even if its reason matches and audit history has no replacement',
    async (provenance) => {
      canReadAudit();
      const ban = takenOver(userId, `Tincazz case #1 (${staffId}): Raid`, undefined, provenance);
      start();
      await vi.advanceTimersByTimeAsync(0);
      expect(guild.bans.remove).not.toHaveBeenCalled();
      expect(modEvents()).toContainEqual({
        type: 'temp_ban_kept',
        userId,
        caseId: ban.id,
        why: 'unverifiable',
      });
    },
  );

  it('leaves a replacement with the same case prefix and a different reason in place', async () => {
    const ban = timedBan(userId, t0);
    bans.set(userId, `${bans.get(userId)} edited`);
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(modEvents()).toContainEqual({
      type: 'temp_ban_kept',
      userId,
      caseId: ban.id,
      why: 'replaced',
    });
  });

  it.each([0, 2_000])(
    'leaves an unseen replacement with a copied reason when audit proves it (clock skew: %d ms)',
    async (skew) => {
      canReadAudit();
      const ban = timedBan(userId, t0);
      const reason = auditReason(ban);
      const discordWriteAt = ban.createdAt + 1 - skew;
      auditBans([
        { id: '2', targetId: userId, executorId: staffId, at: discordWriteAt + 1_000, reason },
        { id: '1', targetId: userId, executorId: botId, at: discordWriteAt, reason },
      ]);
      start();
      await vi.advanceTimersByTimeAsync(0);
      expect(guild.bans.remove).not.toHaveBeenCalled();
      expect(modEvents()).toContainEqual({
        type: 'temp_ban_kept',
        userId,
        caseId: ban.id,
        why: 'replaced',
      });
    },
  );

  it('checks for recent replacement of a written ban even after its own audit entry aged out', async () => {
    canReadAudit();
    const ban = timedBan(userId, t0, t0 - 90 * 24 * hour);
    auditBans([
      {
        id: '1',
        targetId: userId,
        executorId: staffId,
        at: t0 - 24 * hour,
        reason: auditReason(ban),
      },
    ]);
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(modEvents()).toContainEqual({
      type: 'temp_ban_kept',
      userId,
      caseId: ban.id,
      why: 'unverifiable',
    });
  });

  it.each([true, false])(
    'after a restart, requires own audit evidence for an unconfirmed write (%s)',
    async (sawOwnAudit) => {
      const { entry } = reserveCase(container.db, {
        guildId,
        interactionId: 'pending-ban',
        actorId: staffId,
        targetId: userId,
        action: 'ban',
        reason: 'Raid',
        createdAt: t0 - hour,
        expiresAt: t0,
      });
      const reason = auditReason(entry);
      bans.set(userId, reason);
      setTempBan(container.db, {
        guildId,
        userId,
        caseId: entry.id,
        expiresAt: t0,
        banReason: reason,
        provenance: 'written',
        auditSince: t0 - hour + 1,
      });
      if (sawOwnAudit) {
        canReadAudit();
        auditBans([{ id: '1', targetId: userId, executorId: botId, at: t0 - minute, reason }]);
      }
      recoverPendingCases(container.db);
      expect(caseByInteraction(container.db, guildId, 'pending-ban')?.status).toBe('unknown');
      start();
      await vi.advanceTimersByTimeAsync(0);
      expect(guild.bans.remove).toHaveBeenCalledTimes(sawOwnAudit ? 1 : 0);
      if (!sawOwnAudit) {
        expect(modEvents()).toContainEqual({
          type: 'temp_ban_kept',
          userId,
          caseId: entry.id,
          why: 'unverifiable',
        });
      }
    },
  );

  it.each([
    [
      'refused',
      apiError(RESTJSONErrorCodes.MissingPermissions, 403),
      'failed',
      { kind: 'refused', why: 'denied' },
    ],
    [
      'already lifted',
      apiError(RESTJSONErrorCodes.UnknownBan, 404),
      'failed',
      { kind: 'refused', why: 'not-banned' },
    ],
    ['uncertain', new Error('socket hang up'), 'unknown', { kind: 'unconfirmed' }],
    [
      'uncertain 5xx',
      new HTTPError(502, 'Bad Gateway', 'DELETE', '/x', {}),
      'unknown',
      { kind: 'unconfirmed' },
    ],
  ] as const)(
    'logs a %s unban for staff and never retries it',
    async (_name, error, status, outcome) => {
      const ban = timedBan(userId, t0);
      guild.bans.remove.mockRejectedValueOnce(error);
      start();
      await vi.advanceTimersByTimeAsync(0);
      expect(caseByInteraction(container.db, guildId, `expire:${ban.id}`)?.status).toBe(status);
      expect(modEvents()).toEqual([
        expect.objectContaining({ type: 'case', automatic: true, outcome }),
      ]);
      expect(getTempBan(container.db, guildId, userId)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(7 * 24 * hour);
      expect(guild.bans.remove).toHaveBeenCalledOnce();
    },
  );

  it('stops cleanly and starts again as one timer', async () => {
    timedBan(userId, t0 + hour);
    start();
    start();
    expect(vi.getTimerCount()).toBe(1);
    stop?.();
    expect(vi.getTimerCount()).toBe(0);
    expect(container.moderationTempBanTimer).toBeUndefined();
  });
});
