import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { beforeEach, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { jobRuns, ledger, socialActions, wallets } from '../src/db/schema.js';
import { members } from '../src/features/members/config.js';
import { markPresent } from '../src/features/members/departures.js';
import { createMemberReconcileJob } from '../src/features/members/job.js';
import { reconcileGuild } from '../src/features/members/reconcile.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { recordAction, socialLimits } from '../src/features/social/index.js';
import { expectLedgerConsistent } from './support/ledger.js';

const now = 100 * members.graceMs;
let send: ReturnType<typeof vi.fn>;

beforeEach(() => {
  container.db = openDatabase(':memory:');
  send = vi.fn(async () => ({}));
  container.logger = { warn: vi.fn(), info: vi.fn() } as unknown as typeof container.logger;
  container.client = {
    channels: { cache: new Map([['50', { id: '50', isSendable: () => true, send }]]) },
  } as never;
  setLogChannel(container.db, '2', 'economy', '50', 0);
});

function seed(userId: string, balance: number, departedAt: number | null) {
  container.db
    .insert(wallets)
    .values({ guildId: '2', userId, balance, createdAt: 0, departedAt })
    .run();
  container.db
    .insert(ledger)
    .values({
      guildId: '2',
      userId,
      delta: balance,
      balanceAfter: balance,
      reason: 'admin_grant',
      createdAt: 0,
    })
    .run();
}

/**
 * The REST member list of a server holding `ids`, served as Discord does: ascending by ID, a page
 * of at most `limit` members after the `after` cursor. `list` counts the pages requested.
 */
function listing(ids: readonly string[], fails = false) {
  const sorted = [...ids].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const list = vi.fn(async (_route: string, options: { query: URLSearchParams }) => {
    if (fails) throw new Error('x');
    const after = BigInt(options.query.get('after') ?? '0');
    return sorted
      .filter((id) => BigInt(id) > after)
      .slice(0, Number(options.query.get('limit')))
      .map((id) => ({ user: { id } }));
  });
  return { list, client: { rest: { get: list } } as unknown as Client<true> };
}

const guild = (
  ids: string[],
  memberCount = ids.length,
  id = '2',
  lookup: () => Promise<void> = async () => {
    throw Object.assign(new Error('unknown member'), { code: 10007 });
  },
) => ({
  id,
  memberCount,
  client: listing(ids).client,
  members: {
    fetch: async (_options: { user: string; force: true }): Promise<unknown> => {
      await lookup();
      return {};
    },
  },
});

const departedAtOf = (userId: string) =>
  container.db
    .select()
    .from(wallets)
    .all()
    .find((w) => w.userId === userId)?.departedAt;

it('applies a mixed plan and returns the counts', async () => {
  seed('1', 10, null); // missing -> depart
  seed('2', 20, 5); // present -> restore
  seed('3', 700, now - members.graceMs); // purge
  seed('4', 5, null); // stays
  const result = await reconcileGuild(container.db, guild(['2', '4']), now);
  expect(result).toEqual({ departed: 1, restored: 1, purged: ['3'], coinsRemoved: 700 });
  expect(departedAtOf('1')).toBe(now);
  expect(departedAtOf('2')).toBeNull();
  expect(departedAtOf('3')).toBeUndefined();
  expectLedgerConsistent(container.db);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
});

it("a purged member's social action counts go with them, given and received", async () => {
  seed('3', 700, now - members.graceMs); // purge
  seed('4', 5, null); // stays
  for (const [from, to, guildId] of [
    ['3', '4', '2'],
    ['4', '3', '2'],
    ['3', '3', '2'],
    ['4', '4', '2'],
    ['3', '4', '9'],
  ] as const) {
    recordAction(container.db, { guildId, action: 'hug', fromUserId: from, toUserId: to, now: 0 });
  }
  await reconcileGuild(container.db, guild(['4']), now);
  const left = container.db
    .select()
    .from(socialActions)
    .all()
    .map((row) => `${row.guildId}:${row.fromUserId}>${row.toUserId}`);
  expect(left.sort()).toEqual(['2:4>4', '9:3>4']);
});

it('purges the old counts of wallet-less users once Discord confirms they left', async () => {
  seed('4', 5, null); // a present member with a wallet
  const old = now - members.graceMs - 1;
  const counts: [string, string, number][] = [
    ['7', '4', old], // 7: wallet-less, gone, counts older than the grace period
    ['4', '7', old],
    ['8', '4', now - 1000], // 8: wallet-less and gone, but counted recently
    ['9', '4', old], // 9: wallet-less, missing from the roster but Discord still has them
  ];
  for (const [from, to, at] of counts) {
    recordAction(container.db, {
      guildId: '2',
      action: 'poke',
      fromUserId: from,
      toUserId: to,
      now: at,
    });
  }
  const lookups: string[] = [];
  const roster = guild(['4'], 1, '2', async () => undefined);
  roster.members.fetch = (async (options: { user: string; force: true }) => {
    lookups.push(options.user);
    if (options.user === '9') return {};
    throw Object.assign(new Error('unknown member'), { code: 10007 });
  }) as typeof roster.members.fetch;
  await reconcileGuild(container.db, roster, now);
  expect(lookups.sort()).toEqual(['7', '9']);
  const left = container.db
    .select()
    .from(socialActions)
    .all()
    .map((row) => `${row.fromUserId}>${row.toUserId}`);
  expect(left.sort()).toEqual(['8>4', '9>4']);
});

const poke = (from: string, to: string, at: number) =>
  recordAction(container.db, {
    guildId: '2',
    action: 'poke',
    fromUserId: from,
    toUserId: to,
    now: at,
  });

/** A roster of member '4' whose single-member lookups `lookup` answers (throw for an error). */
function rosterOf(lookup: (userId: string) => Promise<unknown>) {
  const lookups: string[] = [];
  const roster = guild(['4'], 1, '2', async () => undefined);
  roster.members.fetch = (async (options: { user: string; force: true }) => {
    lookups.push(options.user);
    return lookup(options.user);
  }) as typeof roster.members.fetch;
  return { roster, lookups };
}

const unknownMember = () => Object.assign(new Error('unknown member'), { code: 10007 });
const countUsers = () =>
  new Set(
    container.db
      .select()
      .from(socialActions)
      .all()
      .map((row) => row.fromUserId),
  );

it('reaches a later wallet-less user when earlier ones stay present', async () => {
  const old = now - members.graceMs - 1;
  const stuck = Array.from({ length: socialLimits.purgesPerRun + 5 }, (_, i) => `1${i}`);
  // the stuck users are stalest and have the lowest IDs: first under any order
  for (const userId of stuck) poke(userId, '4', old - 1000);
  poke('99', '4', old);
  const { roster, lookups } = rosterOf(async (userId) => {
    if (userId === '99') throw unknownMember();
    return {};
  });
  await reconcileGuild(container.db, roster, now);
  expect(lookups.at(-1)).toBe('99');
  expect(countUsers().has('99')).toBe(false);
  expect(countUsers().size).toBe(stuck.length);
});

it('looks up at most lookupsPerRun wallet-less users per run', async () => {
  const old = now - members.graceMs - 1;
  const present = Array.from({ length: socialLimits.lookupsPerRun + 10 }, (_, i) => `1${i}`);
  for (const userId of present) poke(userId, '4', old);
  const { roster, lookups } = rosterOf(async () => ({}));
  await reconcileGuild(container.db, roster, now);
  expect(lookups).toHaveLength(socialLimits.lookupsPerRun);
  expect(countUsers().size).toBe(present.length);
});

it('caps wallet-less count purges per run, and the next run takes the rest', async () => {
  const old = now - members.graceMs - 1;
  const gone = Array.from({ length: socialLimits.purgesPerRun + 2 }, (_, i) => `1${i}`);
  for (const userId of gone) poke(userId, '4', old);
  const { roster } = rosterOf(async () => {
    throw unknownMember();
  });
  await reconcileGuild(container.db, roster, now);
  expect(countUsers().size).toBe(2);
  await reconcileGuild(container.db, roster, now);
  expect(countUsers().size).toBe(0);
});

it('keeps wallet-less counts when the lookup fails with another error, and stops after a cap', async () => {
  const old = now - members.graceMs - 1;
  const failing = Array.from({ length: socialLimits.failedLookupsPerRun + 2 }, (_, i) => `1${i}`);
  for (const userId of failing) poke(userId, '4', old);
  const { roster, lookups } = rosterOf(async () => {
    throw Object.assign(new Error('missing access'), { code: 50001 });
  });
  await reconcileGuild(container.db, roster, now);
  expect(lookups).toHaveLength(socialLimits.failedLookupsPerRun);
  expect(countUsers().size).toBe(failing.length);
});

it('gets past users whose lookup keeps failing at the head of every run', async () => {
  const old = now - members.graceMs - 1;
  // Stalest first, so these come first in every run: they used to end it (three in a row).
  const failing = Array.from({ length: socialLimits.failedLookupsPerRun - 1 }, (_, i) => `1${i}`);
  failing.forEach((userId, i) => {
    poke(userId, '4', old - 1000 + i);
  });
  const gone = ['21', '22', '23'];
  for (const userId of gone) poke(userId, '4', old);
  const { roster, lookups } = rosterOf(async (userId) => {
    if (userId.startsWith('1')) throw Object.assign(new Error('timeout'), { code: 50001 });
    throw unknownMember();
  });
  await reconcileGuild(container.db, roster, now);
  expect(lookups).toEqual([...failing, ...gone]);
  expect(countUsers()).toEqual(new Set(failing));
});

it('treats Unknown User (a deleted account) as absent, for wallets and wallet-less counts', async () => {
  seed('3', 700, now - members.graceMs); // a departed wallet past the grace period
  const old = now - members.graceMs - 1;
  poke('7', '4', old); // wallet-less counts of a deleted account
  const unknownUser = () => Object.assign(new Error('unknown user'), { code: 10013 });
  const { roster, lookups } = rosterOf(async () => {
    throw unknownUser();
  });
  const result = await reconcileGuild(container.db, roster, now);
  expect(lookups.sort()).toEqual(['3', '7']);
  expect(result?.purged).toEqual(['3']);
  expect(departedAtOf('3')).toBeUndefined();
  expect(countUsers().size).toBe(0);
  expect(container.logger.warn).not.toHaveBeenCalled();
});

it('keeps the wallet of a member who came back while the lookup was in flight', async () => {
  seed('3', 700, now - members.graceMs);
  const result = await reconcileGuild(
    container.db,
    guild(['1'], 1, '2', async () => {
      // Discord had already answered that they were gone.
      markPresent(container.db, '2', '3');
      throw Object.assign(new Error('unknown member'), { code: 10007 });
    }),
    now,
  );
  expect(result).toMatchObject({ purged: [], coinsRemoved: 0 });
  expect(departedAtOf('3')).toBeNull();
  expectLedgerConsistent(container.db);
});

it('keeps wallet-less counts made while the lookup was in flight', async () => {
  const old = now - members.graceMs - 1;
  poke('7', '4', old);
  const { roster } = rosterOf(async (userId) => {
    poke('4', userId, now); // counted again just before Discord answered
    throw unknownMember();
  });
  await reconcileGuild(container.db, roster, now);
  expect(countUsers()).toEqual(new Set(['7', '4']));
});

it('does nothing when fetch rejects', async () => {
  seed('1', 10, null);
  const bad = {
    id: '2',
    memberCount: 1,
    client: listing(['1'], true).client,
    members: { fetch: async () => ({}) },
  };
  expect(await reconcileGuild(container.db, bad, now)).toBeUndefined();
  expect(departedAtOf('1')).toBeNull();
});

it('does nothing when the fetch looks incomplete', async () => {
  seed('1', 10, null);
  const ids = Array.from({ length: 94 }, (_, i) => String(1000 + i));
  expect(await reconcileGuild(container.db, guild(ids, 100), now)).toBeUndefined();
  expect(departedAtOf('1')).toBeNull();
});

it('does nothing when the guild reports no members', async () => {
  seed('1', 10, null);
  expect(await reconcileGuild(container.db, guild([], 0), now)).toBeUndefined();
  expect(departedAtOf('1')).toBeNull();
  expect(container.logger.warn).toHaveBeenCalled();
});

it('sends no log when there is nothing to do', async () => {
  seed('1', 10, null);
  const result = await reconcileGuild(container.db, guild(['1']), now);
  expect(result).toEqual({ departed: 0, restored: 0, purged: [], coinsRemoved: 0 });
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
});

function wallet(guildId: string) {
  container.db.insert(wallets).values({ guildId, userId: '1', balance: 1, createdAt: 0 }).run();
}

const spied = (id: string, fails = false) => {
  const { list, client } = listing(['1'], fails);
  return { id, memberCount: 1, client, list, members: { fetch: vi.fn(async () => ({})) } };
};

const clientOf = (...guilds: { id: string }[]) =>
  ({ guilds: { cache: new Map(guilds.map((g) => [g.id, g])) } }) as unknown as Client<true>;

const markers = () =>
  Object.fromEntries(
    container.db
      .select()
      .from(jobRuns)
      .all()
      .map((r) => [r.name, r.lastRunAt]),
  );

const hour = 3_600_000;
const day = 86_400_000;

it('reconciles the second guild when the first fails, and resolves false', async () => {
  wallet('7');
  wallet('8');
  const job = createMemberReconcileJob();
  expect(job.name).toBe('member-reconcile');
  expect(job.everyMs).toBe(0);
  const good = guild(['99'], 1, '8');
  expect(await job.run(clientOf(spied('7', true), good), now)).toBe(false);
  const w = container.db
    .select()
    .from(wallets)
    .all()
    .find((x) => x.guildId === '8');
  expect(w?.departedAt).toBe(now);
  expect(markers()).toEqual({ 'member-reconcile:8': now });
});

it('retries only the failed guild until the succeeded one is due again', async () => {
  wallet('7');
  wallet('8');
  const bad = spied('7', true);
  const good = spied('8');
  const client = clientOf(bad, good);
  const job = createMemberReconcileJob();
  expect(await job.run(client, now)).toBe(false);
  expect(await job.run(client, now + hour)).toBe(false);
  expect(await job.run(client, now + day - 1)).toBe(false);
  expect(bad.list).toHaveBeenCalledTimes(3);
  expect(good.list).toHaveBeenCalledTimes(1);
  await job.run(client, now + day);
  expect(good.list).toHaveBeenCalledTimes(2);
  expect(markers()).toEqual({ 'member-reconcile:8': now + day });
});

it('reconciles a guild with social action counts and no wallets, once', async () => {
  const old = now - members.graceMs - 1;
  // Counts in guild 6 from a user who left long ago, and in guild 7 next to a wallet.
  recordAction(container.db, {
    guildId: '6',
    action: 'hug',
    fromUserId: '3',
    toUserId: '1',
    now: old,
  });
  recordAction(container.db, {
    guildId: '7',
    action: 'hug',
    fromUserId: '3',
    toUserId: '1',
    now: old,
  });
  wallet('7');
  const gone = async () => {
    throw Object.assign(new Error('unknown member'), { code: 10007 });
  };
  const six = { ...spied('6'), members: { fetch: vi.fn(gone) } };
  const seven = { ...spied('7'), members: { fetch: vi.fn(gone) } };
  expect(await createMemberReconcileJob().run(clientOf(six, seven), now)).toBe(true);
  // Each guild's roster is fetched once, though guild 7 has both a wallet and counts.
  expect(six.list).toHaveBeenCalledTimes(1);
  expect(seven.list).toHaveBeenCalledTimes(1);
  expect(markers()).toEqual({ 'member-reconcile:6': now, 'member-reconcile:7': now });
  expect(container.db.select().from(socialActions).all()).toEqual([]);
});

it('never fetches a guild with no wallets or counts', async () => {
  const empty = spied('9');
  expect(await createMemberReconcileJob().run(clientOf(empty), now)).toBe(true);
  expect(empty.list).not.toHaveBeenCalled();
});

it('ignores a wallet guild that is not cached', async () => {
  wallet('7');
  const other = spied('9');
  expect(await createMemberReconcileJob().run(clientOf(other), now)).toBe(true);
  expect(other.list).not.toHaveBeenCalled();
  expect(markers()).toEqual({});
});

it('checks individual members before purging from an incomplete roster', async () => {
  const ids = Array.from({ length: 95 }, (_, i) => String(1000 + i));
  seed('1', 20, 0);
  await reconcileGuild(
    container.db,
    guild(ids, 100, '2', async () => {
      throw new Error('timeout');
    }),
    now,
  );
  expect(departedAtOf('1')).toBe(0);
  await reconcileGuild(
    container.db,
    guild(ids, 100, '2', async () => {}),
    now,
  );
  expect(departedAtOf('1')).toBeNull();
  expect(container.db.select().from(wallets).get()?.balance).toBe(20);
});

it('resolves true after a success and when the guild is skipped as not yet due', async () => {
  wallet('8');
  const good = spied('8');
  const job = createMemberReconcileJob();
  expect(await job.run(clientOf(good), now)).toBe(true);
  expect(await job.run(clientOf(good), now + hour)).toBe(true);
  expect(good.list).toHaveBeenCalledTimes(1);
  expect(markers()).toEqual({ 'member-reconcile:8': now });
});

it('lists a large server page by page, after the highest ID of the page before', async () => {
  const ids = Array.from({ length: 2500 }, (_, i) => String(5000 + i));
  seed('5000', 10, 3); // on the first page: restored
  seed('7499', 10, 3); // on the last page: restored
  seed('1', 10, null); // on no page: departed
  const { list, client } = listing(ids);
  const result = await reconcileGuild(
    container.db,
    { id: '2', memberCount: ids.length, client, members: { fetch: async () => ({}) } },
    now,
  );
  expect(result).toMatchObject({ departed: 1, restored: 2 });
  expect(list.mock.calls.map(([, { query }]) => query.get('after'))).toEqual(['0', '5999', '6999']);
});

it('changes nothing when a later page fails', async () => {
  const ids = Array.from({ length: 2500 }, (_, i) => String(5000 + i));
  seed('1', 10, null);
  const { list, client } = listing(ids);
  list.mockImplementationOnce(list.getMockImplementation() as never);
  list.mockRejectedValueOnce(new Error('timeout'));
  const result = await reconcileGuild(
    container.db,
    { id: '2', memberCount: ids.length, client, members: { fetch: async () => ({}) } },
    now,
  );
  expect(result).toBeUndefined();
  expect(list).toHaveBeenCalledTimes(2);
  expect(departedAtOf('1')).toBeNull();
});

it('reads the due markers without scanning wallets on a tick with nothing due', async () => {
  wallet('8');
  const good = spied('8');
  const job = createMemberReconcileJob();
  await job.run(clientOf(good), now);
  const select = vi.spyOn(container.db, 'select');
  expect(await job.run(clientOf(good), now + hour)).toBe(true);
  // One query for every marker, and none of the wallet or count tables.
  expect(select).toHaveBeenCalledTimes(1);
  select.mockRestore();
});
