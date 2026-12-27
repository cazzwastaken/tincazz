import { container } from '@sapphire/framework';
import { AuditLogEvent, Events } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { wallets } from '../src/db/schema.js';
import { finish, guardKey, resetGuard, tryBegin } from '../src/features/honeypot/guard.js';
import { onModAuditEntry } from '../src/features/moderation/audit.js';
import { finishCase, recordDynoCases, reserveCase } from '../src/features/moderation/cases.js';
import {
  joinLogLimits,
  logMemberJoin,
  logMemberLeave,
  resetJoinLog,
} from '../src/features/moderation/join-log.js';
import { setJoinLogs, setLogChannel } from '../src/features/settings/store.js';
import { stopTimers } from '../src/shutdown.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

const guildId = '100000000000000001';
const botId = '100000000000000004';
const staffId = '100000000000000002';
const logId = '100000000000000010';
const now = 1_800_000_000_000;
const minute = 60_000;
const day = 24 * 60 * minute;
const guild = { id: guildId };

let client: ReturnType<typeof createClient>;
let log: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  client.user = { id: botId } as never;
});

beforeEach(() => {
  vi.useFakeTimers({ now });
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  log = vi.fn(async () => ({}));
  client.channels.cache.set(logId, { id: logId, isSendable: () => true, send: log } as never);
  setLogChannel(container.db, guildId, 'mod', logId, 1);
  setJoinLogs(container.db, guildId, true, 1);
});

afterEach(() => {
  resetJoinLog();
  resetGuard();
  closeDatabase(container.db);
  vi.useRealTimers();
});

const userId = (n: number) => String(200_000_000_000_000_000n + BigInt(n));

function person(
  id: string,
  {
    bot = false,
    ageDays = 400,
    joinedAt = now,
  }: { bot?: boolean; ageDays?: number; joinedAt?: number | null } = {},
) {
  return {
    id,
    guild,
    joinedTimestamp: joinedAt,
    user: { id, bot, createdTimestamp: now - ageDays * day },
  } as never;
}

function addCase(targetId: string, action: 'kick' | 'ban' | 'warn', createdAt: number) {
  return reserveCase(container.db, {
    guildId,
    interactionId: `${action}:${targetId}:${createdAt}`,
    actorId: staffId,
    targetId,
    action,
    reason: 'Spam',
    createdAt,
    status: 'applied',
  }).entry;
}

const cards = () => log.mock.calls.map(([body]) => cardText(body as never));
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const left = async (member: never) => {
  logMemberLeave(member);
  await pass(joinLogLimits.leaveHoldMs);
};
/** An audit log entry of staff removing someone in Discord's own menu. */
const nativeRemoval = (targetId: string, action = AuditLogEvent.MemberKick) =>
  void onModAuditEntry(
    {
      id: '1',
      action,
      changes: [],
      createdTimestamp: Date.now(),
      executorId: staffId,
      targetId,
    } as never,
    guild as never,
  );

describe('the join and leave log', () => {
  it('shows the account age and earlier cases of a join, and marks bots and new accounts', async () => {
    addCase(userId(1), 'warn', now - day);
    addCase(userId(1), 'kick', now - 1);
    recordDynoCases(
      container.db,
      guildId,
      '9',
      [
        {
          messageId: '1',
          actorId: staffId,
          targetId: userId(1),
          action: 'warn',
          reason: 'Old',
          createdAt: 1,
        },
      ],
      false,
    );
    logMemberJoin(person(userId(1), { ageDays: 2.9 }));
    logMemberJoin(person(userId(2), { bot: true }));
    await pass(0);
    const [first, second] = cards();
    expect(first).toContain('Member joined');
    expect(first).toContain(`<@${userId(1)}>`);
    expect(first).toContain('**Account age:** 2 days (new account)');
    // The imported case is left out: its channel may be private.
    expect(first).toContain('**Earlier cases:** 2.');
    expect(second).toContain('Bot joined');
    expect(second).toContain('**Account age:** 400 days, created');
    expect(second).toContain('**Earlier cases:** none');
  });

  it('shows how long a leaver was a member, or that it is unknown', async () => {
    logMemberLeave(person(userId(1), { joinedAt: now - 3 * day - minute }));
    logMemberLeave(person(userId(2), { joinedAt: null, bot: true }));
    expect(cards()).toEqual([]);
    await pass(joinLogLimits.leaveHoldMs);
    const [first, second] = cards();
    expect(first).toContain('Member left');
    expect(first).toContain('**Member for:** 3 days, since');
    // The time of the leave, not of the card.
    expect(first).toContain(`<t:${now / 1000}:f>`);
    expect(second).toContain('Bot left');
    expect(second).toContain('**Member for:** unknown');
  });

  it('does nothing while it is off or there is no mod log', async () => {
    const query = vi.spyOn(container.db, 'select');
    for (const off of [
      () => setJoinLogs(container.db, guildId, false, 1),
      () => {
        setJoinLogs(container.db, guildId, true, 1);
        setLogChannel(container.db, guildId, 'mod', null, 1);
      },
    ]) {
      off();
      logMemberJoin(person(userId(1)));
      query.mockClear();
      logMemberJoin(person(userId(1)));
      logMemberLeave(person(userId(1)));
      expect(query).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(container.memberJoinLog).toBeUndefined();
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('drops a held leave and a pending summary once it is turned off', async () => {
    for (let i = 0; i < 7; i++) logMemberJoin(person(userId(i)));
    logMemberLeave(person(userId(1)));
    await pass(0);
    setJoinLogs(container.db, guildId, false, 1);
    await pass(joinLogLimits.windowMs);
    expect(cards()).toHaveLength(joinLogLimits.cardsPerWindow);
  });
});

describe('a leave that already has a card', () => {
  it.each(['kick', 'ban'] as const)('is not logged after a %s by the bot', async (action) => {
    // Reserved before its DM and Discord's answer, so earlier than the leave.
    addCase(userId(1), action, now - 20_000);
    await left(person(userId(1), { joinedAt: now - day }));
    expect(cards()).toEqual([]);
  });

  it('is logged when the kick failed, was before this membership, or was about someone else', async () => {
    const failed = addCase(userId(1), 'kick', now - 1000);
    container.db.$client.prepare("UPDATE moderation_cases SET status = 'pending'").run();
    finishCase(container.db, guildId, failed.id, 'failed');
    addCase(userId(2), 'kick', now - 2 * minute);
    addCase(userId(3), 'warn', now - 1000);
    logMemberLeave(person(userId(1), { joinedAt: now - day }));
    logMemberLeave(person(userId(2), { joinedAt: now - minute }));
    logMemberLeave(person(userId(3), { joinedAt: now - day }));
    await pass(joinLogLimits.leaveHoldMs);
    expect(cards()).toHaveLength(3);
  });

  it('is not logged after a kick or ban in Discord, whichever event comes first', async () => {
    nativeRemoval(userId(1));
    logMemberLeave(person(userId(1)));
    logMemberLeave(person(userId(2)));
    await pass(1000);
    nativeRemoval(userId(2), AuditLogEvent.MemberBanAdd);
    await pass(joinLogLimits.leaveHoldMs);
    expect(cards()).toHaveLength(2);
    expect(cards().join()).not.toContain('Member left');

    // One entry explains one leave: coming back and leaving is a leave.
    await left(person(userId(1), { joinedAt: Date.now() }));
    expect(cards().at(-1)).toContain('Member left');
  });

  it('forgets an audit entry that no leave followed', async () => {
    nativeRemoval(userId(1), AuditLogEvent.MemberBanAdd);
    await pass(joinLogLimits.removalTtlMs);
    await left(person(userId(1)));
    expect(cards().at(-1)).toContain('Member left');
  });

  it('is not logged for a honeypot softban, running or done, but is after a failed one', async () => {
    const key = (n: number) => guardKey(guildId, userId(n));
    for (const n of [1, 2, 3]) tryBegin(key(n), now);
    for (const n of [1, 2, 3]) logMemberLeave(person(userId(n)));
    await pass(1000);
    finish(key(2), Date.now(), 'softbanned');
    finish(key(3), Date.now(), 'failed');
    await pass(joinLogLimits.leaveHoldMs);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain(userId(3));
  });
});

describe('a burst', () => {
  it('posts a few cards and one summary with everyone else counted', async () => {
    addCase(userId(7), 'warn', now - day);
    for (let i = 0; i < 30; i++) {
      logMemberJoin(person(userId(i), { ageDays: i % 2 ? 1 : 400, bot: i === 29 }));
    }
    for (let i = 0; i < 12; i++) logMemberLeave(person(userId(i)));
    await pass(joinLogLimits.windowMs - 1);
    expect(cards()).toHaveLength(joinLogLimits.cardsPerWindow);
    await pass(1);
    expect(cards()).toHaveLength(joinLogLimits.cardsPerWindow + 1);
    const summary = cards().at(-1) ?? '';
    expect(summary).toContain('**Joined:** 25 accounts:');
    expect(summary).toContain('and 15 more');
    expect(summary).toContain('**New accounts:** 13');
    expect(summary).toContain('**With earlier cases:** 1.');
    expect(summary).toContain('**Left:** 12 accounts:');
    expect(summary).toContain('**Bots:** 1');

    // The next window starts over, and a quiet one posts no summary.
    logMemberJoin(person(userId(50)));
    await pass(joinLogLimits.windowMs);
    expect(cards()).toHaveLength(joinLogLimits.cardsPerWindow + 2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts each server on its own', async () => {
    const other = { id: '300000000000000001' };
    setLogChannel(container.db, other.id, 'mod', logId, 1);
    setJoinLogs(container.db, other.id, true, 1);
    for (let i = 0; i < 6; i++) logMemberJoin(person(userId(i)));
    logMemberJoin({ ...(person(userId(9)) as object), guild: other } as never);
    await pass(0);
    expect(cards()).toHaveLength(joinLogLimits.cardsPerWindow + 1);
  });
});

const addWallet = () =>
  container.db
    .insert(wallets)
    .values({ guildId, userId: userId(1), balance: 5, createdAt: 1 })
    .run();

describe('the member listeners', () => {
  it('log the leave of an uncached member and still do their own work', async () => {
    addWallet();
    const channels = { cache: new Map() };
    const member = {
      ...(person(userId(1), { joinedAt: null }) as object),
      partial: true,
      guild: { ...guild, channels },
    };
    client.emit(Events.GuildMemberRemove, member as never);
    const wallet = container.db.select().from(wallets).get();
    expect(wallet?.departedAt).toBe(now);
    await pass(joinLogLimits.leaveHoldMs);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain('**Member for:** unknown');
  });

  it('do their own work when the log fails', () => {
    addWallet();
    container.memberJoinLog = {
      get stopped(): boolean {
        throw new Error('broken');
      },
    } as never;
    client.emit(Events.GuildMemberRemove, person(userId(1)));
    delete container.memberJoinLog;
    expect(container.db.select().from(wallets).get()?.departedAt).toBe(now);
    expect(container.logger.error).toHaveBeenCalledOnce();
  });
});

// Last: a shutdown can't be undone for this file's copy of the module.
it('posts held leaves and the open summary at shutdown, and nothing after it', async () => {
  for (let i = 0; i < 6; i++) logMemberJoin(person(userId(i)));
  logMemberLeave(person(userId(1)));
  stopTimers();
  logMemberJoin(person(userId(8)));
  logMemberLeave(person(userId(8)));
  expect(vi.getTimerCount()).toBe(0);
  await pass(0);
  expect(cards()).toHaveLength(joinLogLimits.cardsPerWindow + 1);
  expect(cards().at(-1)).toContain('**Joined:** 1 account:');
  expect(cards().at(-1)).toContain('**Left:** 1 account:');
});
