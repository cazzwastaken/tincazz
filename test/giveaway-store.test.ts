import { and, eq, isNotNull } from 'drizzle-orm';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { giveawayEntries, giveaways, ledger, wallets } from '../src/db/schema.js';
import { startingBalance } from '../src/features/economy/config.js';
import { giveaway } from '../src/features/giveaways/config.js';
import {
  activeGiveaways,
  cancelGiveaway,
  cancelGiveawayPosts,
  canRedrawClaims,
  claimPrize,
  countEntrants,
  currentWinners,
  dueGiveaways,
  editGiveaway,
  endGiveawayNow,
  enterGiveaway,
  entrantPool,
  entrantsPage,
  entryOf,
  entryPosition,
  entryTotals,
  expiredClaims,
  type Giveaway,
  getGiveaway,
  giveawayRules,
  giveawayWinnerIds,
  giveawayWinners,
  importLegacyEntries,
  leaveGiveaway,
  liveGiveawayCount,
  markAnnounced,
  markDmAttempted,
  type NewGiveaway,
  newCreationId,
  nextClaimDeadline,
  pruneGiveawayEntries,
  queueGiveaway,
  recordClaimRedraw,
  recordDraw,
  recordReroll,
  refreshPendingGiveaways,
  removeEntrant,
  removeMemberEntries,
  requestGiveawayCardRefresh,
  requestGiveawayRefresh,
  searchGiveaways,
  snowflakeTime,
  spawnRepeat,
  startScheduled,
  updateGiveaway,
} from '../src/features/giveaways/store.js';
import { testDatabase } from './support/db.js';
import { enterAll, type GiveawayOptions, openGiveaway } from './support/giveaways.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const now = Date.UTC(2026, 9, 15);
const discordEpoch = 1_420_070_400_000n;
/** How far off the runner's own next look at a running giveaway is, in these tests. */
const recount = 15 * minute;

let db: Db;

beforeEach(() => {
  db = testDatabase();
});

afterEach(() => {
  closeDatabase(db);
});

/** A message ID Discord would have given a post made at `at`. */
const snowflakeAt = (at: number) => ((BigInt(at) - discordEpoch) << 22n).toString();

function queue(details: Partial<NewGiveaway> = {}, at = now): Giveaway {
  return queueGiveaway(
    db,
    {
      creationId: '1',
      guildId: '10',
      channelId: '20',
      hostId: '2',
      prize: 'Nitro',
      durationMs: hour,
      ...details,
    },
    at,
  );
}

function open(options: GiveawayOptions = {}, messageId = '30', endsAt = now + hour): Giveaway {
  return openGiveaway(db, '10', '20', messageId, 'Nitro', '2', endsAt, now, {
    durationMs: hour,
    ...options,
  });
}

const read = (row: Giveaway) => getGiveaway(db, row.guildId, row.id);
const winners = (row: Giveaway) => giveawayWinners(db, row.guildId, row.id);
const entrants = (row: Giveaway) => entrantPool(db, row).map((entry) => entry.userId);
const prizeRows = () => db.select().from(ledger).where(eq(ledger.reason, 'giveaway')).all();

/** An ended giveaway whose first `winnerCount` entrants won, announced as the runner would. */
function drawn(options: GiveawayOptions, users: string[], messageId = '30'): Giveaway {
  const row = open(options, messageId);
  enterAll(db, row, users, now);
  const ended = recordDraw(
    db,
    row,
    { winners: users.slice(0, options.winnerCount ?? 1), entryCount: users.length, poolHash: 'h1' },
    now,
  );
  if (!ended) throw new Error('Could not draw test giveaway');
  markAnnounced(db, ended, 1);
  return read(ended) as Giveaway;
}

describe('queueGiveaway', () => {
  it('numbers giveaways per server and returns the first for a repeated creation ID', () => {
    const first = queue({ roles: { requiredRoleIds: ['r1'] } });
    const second = queue({ creationId: '2' });
    const elsewhere = queue({ creationId: '3', guildId: '11' });
    const repeated = queue({ prize: 'Other', roles: { requiredRoleIds: ['r1', 'r2'] } });

    expect([first.id, second.id, elsewhere.id]).toEqual([1, 2, 1]);
    expect(repeated).toEqual(first);
    expect(db.select().from(giveaways).all()).toHaveLength(3);
    expect(giveawayRules(db, '10', first.id).requiredRoleIds).toEqual(['r1']);
  });

  it('queues a later start as scheduled and anything else as publishing', () => {
    const later = queue({ startsAt: now + 10 * minute });
    const due = queue({ creationId: '2', startsAt: now });
    const plain = queue({ creationId: '3' });

    expect(later).toMatchObject({
      status: 'scheduled',
      startsAt: now + 10 * minute,
      nextSyncAt: now + 10 * minute,
      endsAt: null,
    });
    expect(due).toMatchObject({ status: 'publishing', startsAt: null, nextSyncAt: now });
    expect(plain).toMatchObject({ status: 'publishing', startsAt: null, nextSyncAt: now });
  });

  it('stores every setting and role rule, defaulting to a one-winner classic giveaway', () => {
    const plain = queue();
    expect(plain).toMatchObject({
      kind: 'classic',
      winnerCount: 1,
      boostersOnly: false,
      requireAllRoles: false,
      coinPrize: null,
      claimWithinMs: null,
      round: 0,
      announcedRound: 0,
    });
    expect(giveawayRules(db, '10', plain.id)).toEqual({
      requiredRoleIds: [],
      blockedRoleIds: [],
      bypassRoleIds: [],
      bonus: [],
    });

    const full = queue({
      creationId: '2',
      kind: 'drop',
      winnerCount: 5,
      description: 'Be quick',
      sponsorId: '7',
      pingRoleId: 'p',
      winnerRoleId: 'w',
      coinPrize: 100,
      minAccountAgeMs: day,
      minMemberAgeMs: hour,
      boostersOnly: true,
      requireAllRoles: true,
      claimWithinMs: 10 * minute,
      repeatEveryMs: 7 * day,
      roles: {
        requiredRoleIds: ['r2', 'r1'],
        blockedRoleIds: ['b'],
        bypassRoleIds: ['y'],
        bonus: [
          { roleId: 'x', bonus: 3 },
          { roleId: 'r1', bonus: 1 },
        ],
      },
    });
    expect(read(full)).toMatchObject({
      kind: 'drop',
      winnerCount: 5,
      description: 'Be quick',
      sponsorId: '7',
      pingRoleId: 'p',
      winnerRoleId: 'w',
      coinPrize: 100,
      minAccountAgeMs: day,
      minMemberAgeMs: hour,
      boostersOnly: true,
      requireAllRoles: true,
      claimWithinMs: 10 * minute,
      repeatEveryMs: 7 * day,
    });
    expect(giveawayRules(db, '10', full.id)).toEqual({
      requiredRoleIds: ['r2', 'r1'],
      blockedRoleIds: ['b'],
      bypassRoleIds: ['y'],
      bonus: [
        { roleId: 'x', bonus: 3 },
        { roleId: 'r1', bonus: 1 },
      ],
    });
  });

  it('counts scheduled, publishing and open giveaways as live', () => {
    queue({ startsAt: now + hour });
    queue({ creationId: '2' });
    open({}, '31');
    const ended = drawn({}, ['a'], '32');
    const cancelled = open({}, '33');
    cancelGiveaway(db, '10', cancelled.id, now);
    queue({ creationId: '4', guildId: '11' });

    expect(ended.status).toBe('ended');
    expect(liveGiveawayCount(db, '10')).toBe(3);
  });
});

describe('creation IDs', () => {
  it('are snowflakes created at the given time, distinct for each attempt', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2016, 0, 1), max: Date.UTC(2100, 0, 1) }),
        fc.stringMatching(/^\d{1,20}$/),
        fc.integer({ min: 1, max: 1_000_000 }),
        (at, guildId, id) => {
          const first = newCreationId(at, guildId, id);
          const second = newCreationId(at, guildId, id, 1);
          expect(snowflakeTime(first)).toBe(at);
          expect(second).not.toBe(first);
          expect(BigInt(second) - BigInt(first)).toBe(1n);
        },
      ),
    );
  });

  it('reads no time from something that is not a snowflake', () => {
    expect(snowflakeTime(null)).toBeNull();
    expect(snowflakeTime('30')).toBeNull();
    expect(snowflakeTime('abc')).toBeNull();
    expect(snowflakeTime(snowflakeAt(now))).toBe(now);
  });
});

describe('startScheduled', () => {
  it('starts a due scheduled giveaway once, with a fresh creation snowflake', () => {
    const startsAt = now + 10 * minute;
    const row = queue({ creationId: snowflakeAt(now), startsAt });

    expect(startScheduled(db, row, startsAt - 1)).toBeUndefined();
    const started = startScheduled(db, row, startsAt + 500);
    expect(started).toMatchObject({
      status: 'publishing',
      startsAt: null,
      nextSyncAt: startsAt + 500,
    });
    expect(started?.creationId).not.toBe(row.creationId);
    expect(snowflakeTime(started?.creationId ?? null)).toBe(startsAt + 500);
    expect(startScheduled(db, row, startsAt + 1000)).toBeUndefined();
  });

  it('moves past a creation ID another giveaway holds', () => {
    const row = queue({ startsAt: now + minute });
    const taken = newCreationId(now + minute, row.guildId, row.id);
    queue({ creationId: taken });

    const started = startScheduled(db, row, now + minute);
    expect(started?.creationId).toBe(newCreationId(now + minute, row.guildId, row.id, 1));
  });

  it('does not start a giveaway that is not scheduled', () => {
    expect(startScheduled(db, queue(), now)).toBeUndefined();
    const cancelled = queue({ creationId: '2', startsAt: now + minute });
    cancelGiveaway(db, '10', cancelled.id, now);
    expect(startScheduled(db, cancelled, now + minute)).toBeUndefined();
  });
});

describe('entries', () => {
  it('enters once, with the weight given, and reports a repeat', () => {
    const row = open();

    expect(enterGiveaway(db, row, 'a', 3, now)).toEqual({
      kind: 'entered',
      entries: 3,
      ended: false,
    });
    expect(enterGiveaway(db, row, 'a', 1, now + 1)).toEqual({ kind: 'already', entries: 3 });
    expect(entryOf(db, row, 'a')).toEqual({ entries: 3, enteredAt: now, joinedAt: null });
    expect(entryOf(db, row, 'b')).toBeUndefined();
    expect(countEntrants(db, row)).toBe(1);
  });

  it('refuses entries unless the giveaway is open and running', () => {
    const publishing = queue();
    const ended = open({}, '31', now + minute);
    const cancelled = open({}, '32');
    cancelGiveaway(db, '10', cancelled.id, now);

    expect(enterGiveaway(db, publishing, 'a', 1, now)).toEqual({ kind: 'closed' });
    expect(enterGiveaway(db, ended, 'a', 1, now + minute)).toEqual({ kind: 'closed' });
    expect(enterGiveaway(db, cancelled, 'a', 1, now)).toEqual({ kind: 'closed' });
    expect(countEntrants(db, ended)).toBe(0);
  });

  it('refuses a weight that is not a positive integer', () => {
    const row = open();
    for (const weight of [0, -1, 1.5, Number.NaN]) {
      expect(() => enterGiveaway(db, row, 'a', weight, now)).toThrow(RangeError);
    }
  });

  it('is full at the entry limit', () => {
    const row = open();
    const rows = Array.from({ length: giveaway.maxEntries }, (_, i) => ({
      guildId: row.guildId,
      giveawayId: row.id,
      userId: `u${i}`,
      enteredAt: now,
    }));
    for (let i = 0; i < rows.length; i += 2000) {
      db.insert(giveawayEntries)
        .values(rows.slice(i, i + 2000))
        .run();
    }

    expect(enterGiveaway(db, row, 'late', 1, now)).toEqual({ kind: 'full' });
    expect(enterGiveaway(db, row, 'u0', 1, now)).toEqual({ kind: 'already', entries: 1 });
  });

  it('lets an entrant leave an open classic giveaway only', () => {
    const row = open();
    const drop = open({ kind: 'drop', winnerCount: 3 }, '31');
    enterAll(db, row, ['a', 'b'], now);
    enterGiveaway(db, drop, 'a', 1, now);

    expect(leaveGiveaway(db, row, 'a')).toBe(true);
    expect(leaveGiveaway(db, row, 'a')).toBe(false);
    expect(leaveGiveaway(db, drop, 'a')).toBe(false);
    expect(entrants(row)).toEqual(['b']);

    recordDraw(db, row, { winners: ['b'], entryCount: 1, poolHash: 'h' }, now);
    expect(leaveGiveaway(db, row, 'b')).toBe(false);
  });

  it('pages entrants in entry order, ties in the order they came', () => {
    const row = open();
    const users = Array.from({ length: 25 }, (_, i) => `u${i}`);
    // Every pair enters in the same millisecond.
    users.forEach((userId, i) => {
      enterGiveaway(db, row, userId, 1 + (i % 3), now + Math.floor(i / 2));
    });

    const first = entrantsPage(db, row, 0, 10);
    expect(first.total).toBe(25);
    expect(first.rows.map((entry) => entry.userId)).toEqual(users.slice(0, 10));
    expect(first.rows[2]).toEqual({ userId: 'u2', entries: 3, enteredAt: now + 1, joinedAt: null });
    expect(entrantsPage(db, row, 2, 10).rows.map((entry) => entry.userId)).toEqual(users.slice(20));
    expect(entrantsPage(db, row, 3, 10).rows).toEqual([]);
    expect(entrantsPage(db, row, -1, 10).rows).toEqual(first.rows);
    expect(entryPosition(db, row, 'u0')).toBe(1);
    expect(entryPosition(db, row, 'u1')).toBe(2);
    expect(entryPosition(db, row, 'u24')).toBe(25);
    expect(entryPosition(db, row, 'nobody')).toBeUndefined();
  });

  it('gives the pool with weights, minus anyone excluded', () => {
    const row = open();
    enterGiveaway(db, row, 'a', 1, now);
    enterGiveaway(db, row, 'b', 4, now + 1);
    enterGiveaway(db, row, 'c', 2, now + 2);

    expect(entrantPool(db, row)).toEqual([
      { userId: 'a', weight: 1 },
      { userId: 'b', weight: 4 },
      { userId: 'c', weight: 2 },
    ]);
    expect(entrantPool(db, row, new Set(['b']))).toEqual([
      { userId: 'a', weight: 1 },
      { userId: 'c', weight: 2 },
    ]);
  });

  it("removes a departed member's entries from the server's open giveaways only", () => {
    const first = open();
    const second = open({}, '31');
    const ended = open({}, '32');
    const elsewhere = openGiveaway(db, '11', '20', '33', 'Nitro', '2', now + hour, now);
    for (const row of [first, second, ended, elsewhere]) enterAll(db, row, ['a', 'b'], now);
    recordDraw(db, ended, { winners: ['b'], entryCount: 2, poolHash: 'h' }, now);

    expect(removeMemberEntries(db, '10', 'a')).toEqual([first.id, second.id]);
    expect(removeMemberEntries(db, '10', 'a')).toEqual([]);
    expect(entrants(first)).toEqual(['b']);
    expect(entrants(second)).toEqual(['b']);
    expect(entrants(ended)).toEqual(['a', 'b']);
    expect(entrants(elsewhere)).toEqual(['a', 'b']);
  });

  it("imports a legacy giveaway's reactors once", () => {
    const row = open();
    const legacy = updateGiveaway(db, row, { legacyReactions: true, cardSyncedAt: now });
    if (!legacy) throw new Error('Could not mark the test giveaway as legacy');
    enterGiveaway(db, row, 'a', 2, now);

    const imported = importLegacyEntries(db, legacy, ['b', 'a', 'c', 'b'], now + 1);
    expect(imported).toMatchObject({ legacyReactions: false, cardSyncedAt: null });
    expect(entrantPool(db, row)).toEqual([
      { userId: 'a', weight: 2 },
      { userId: 'b', weight: 1 },
      { userId: 'c', weight: 1 },
    ]);
    expect(importLegacyEntries(db, legacy, ['d'], now + 2)).toBeUndefined();
    expect(countEntrants(db, row)).toBe(3);
  });
});

describe('staff removal', () => {
  const tombstones = (row: Giveaway) =>
    db
      .select()
      .from(giveawayEntries)
      .where(
        and(
          eq(giveawayEntries.guildId, row.guildId),
          eq(giveawayEntries.giveawayId, row.id),
          isNotNull(giveawayEntries.removedAt),
        ),
      )
      .all();

  it('removes an entrant for good, their entry kept out of every count, list and pool', () => {
    const row = open();
    enterGiveaway(db, row, 'a', 1, now);
    enterGiveaway(db, row, 'b', 5, now + 1);
    enterGiveaway(db, row, 'c', 2, now + 2);

    expect(removeEntrant(db, row, 'b', now + 10)).toBe('removed');
    expect(removeEntrant(db, row, 'b', now + 11)).toBe('already');
    expect(enterGiveaway(db, row, 'b', 1, now + 12)).toEqual({ kind: 'removed' });
    expect(leaveGiveaway(db, row, 'b')).toBe(false);
    expect(tombstones(row)).toEqual([
      expect.objectContaining({ userId: 'b', entries: 5, enteredAt: now + 1, removedAt: now + 10 }),
    ]);

    expect(entryOf(db, row, 'b')).toBeUndefined();
    expect(entryPosition(db, row, 'b')).toBeUndefined();
    expect(entryPosition(db, row, 'c')).toBe(2);
    expect(countEntrants(db, row)).toBe(2);
    expect(entryTotals(db, row)).toEqual({ entrants: 2, entries: 3 });
    expect(entrantsPage(db, row, 0, 10)).toEqual({
      total: 2,
      rows: [
        { userId: 'a', entries: 1, enteredAt: now, joinedAt: null },
        { userId: 'c', entries: 2, enteredAt: now + 2, joinedAt: null },
      ],
    });
    expect(entrantPool(db, row)).toEqual([
      { userId: 'a', weight: 1 },
      { userId: 'c', weight: 2 },
    ]);
  });

  it('bars someone who never entered', () => {
    const row = open();

    expect(removeEntrant(db, row, 'x', now)).toBe('barred');
    expect(removeEntrant(db, row, 'x', now + 1)).toBe('already');
    expect(enterGiveaway(db, row, 'x', 3, now + 2)).toEqual({ kind: 'removed' });
    expect(tombstones(row)).toEqual([
      expect.objectContaining({ userId: 'x', entries: 1, enteredAt: now, removedAt: now }),
    ]);
    expect(countEntrants(db, row)).toBe(0);
    expect(entryTotals(db, row)).toEqual({ entrants: 0, entries: 0 });
  });

  it('only acts on an open giveaway', () => {
    const publishing = queue();
    const ended = drawn({}, ['a'], '31');

    expect(removeEntrant(db, publishing, 'a', now)).toBe('closed');
    expect(removeEntrant(db, ended, 'a', now)).toBe('closed');
    expect(entrants(ended)).toEqual(['a']);
    expect(tombstones(publishing)).toEqual([]);
  });

  it('refuses once the time is up, while the draw may be running', () => {
    const row = open({}, '30', now + hour);
    enterAll(db, row, ['a'], now);

    expect(removeEntrant(db, row, 'a', now + hour)).toBe('closed');
    expect(removeEntrant(db, row, 'x', now + hour)).toBe('closed');
    expect(entrantPool(db, row)).toEqual([{ userId: 'a', weight: 1 }]);
    expect(tombstones(row)).toEqual([]);
  });

  it('frees the place in a drop, which fills without the removed entrant', () => {
    const drop = open({ kind: 'drop', winnerCount: 2 });
    enterGiveaway(db, drop, 'a', 1, now);

    expect(removeEntrant(db, drop, 'a', now + 1)).toBe('removed');
    expect(enterGiveaway(db, drop, 'b', 1, now + 2)).toMatchObject({ ended: false });
    expect(enterGiveaway(db, drop, 'a', 1, now + 3)).toEqual({ kind: 'removed' });
    expect(enterGiveaway(db, drop, 'c', 1, now + 4)).toMatchObject({ ended: true });
    expect(giveawayWinnerIds(winners(drop))).toEqual(['b', 'c']);
    expect(read(drop)?.entryCount).toBe(2);
  });

  it('does not count removed entrants against the entry limit', () => {
    const row = open();
    const rows = Array.from({ length: giveaway.maxEntries }, (_, i) => ({
      guildId: row.guildId,
      giveawayId: row.id,
      userId: `u${i}`,
      enteredAt: now,
    }));
    for (let i = 0; i < rows.length; i += 2000) {
      db.insert(giveawayEntries)
        .values(rows.slice(i, i + 2000))
        .run();
    }
    expect(removeEntrant(db, row, 'u0', now)).toBe('removed');

    expect(enterGiveaway(db, row, 'late', 1, now)).toMatchObject({ kind: 'entered' });
    expect(enterGiveaway(db, row, 'later', 1, now)).toEqual({ kind: 'full' });
  });

  it('stays when the member leaves the server and comes back', () => {
    const row = open();
    enterAll(db, row, ['a', 'b'], now);
    removeEntrant(db, row, 'a', now);
    removeEntrant(db, row, 'x', now);

    expect(removeMemberEntries(db, '10', 'a')).toEqual([]);
    expect(removeMemberEntries(db, '10', 'x')).toEqual([]);
    expect(tombstones(row).map((entry) => entry.userId)).toEqual(['a', 'x']);
    expect(enterGiveaway(db, row, 'a', 1, now + 1)).toEqual({ kind: 'removed' });
    expect(enterGiveaway(db, row, 'x', 1, now + 1)).toEqual({ kind: 'removed' });
  });

  it('is pruned with the entries once the giveaway is old', () => {
    const row = open();
    enterAll(db, row, ['a', 'b'], now);
    removeEntrant(db, row, 'a', now);
    removeEntrant(db, row, 'x', now);
    recordDraw(db, row, { winners: ['b'], entryCount: 1, poolHash: 'h' }, now);

    expect(pruneGiveawayEntries(db, now + 1)).toBe(3);
    expect(tombstones(row)).toEqual([]);
  });
});

describe('drops', () => {
  it('ends with the entry that fills the last place, every entrant a winner in entry order', () => {
    const row = open({ kind: 'drop', winnerCount: 3, claimWithinMs: 10 * minute });

    expect(enterGiveaway(db, row, 'b', 1, now)).toMatchObject({ kind: 'entered', ended: false });
    expect(enterGiveaway(db, row, 'a', 1, now + 1)).toMatchObject({ ended: false });
    expect(enterGiveaway(db, row, 'c', 1, now + 2)).toEqual({
      kind: 'entered',
      entries: 1,
      ended: true,
    });
    expect(enterGiveaway(db, row, 'd', 1, now + 3)).toEqual({ kind: 'closed' });

    expect(read(row)).toMatchObject({
      status: 'ended',
      round: 1,
      entryCount: 3,
      drawnAt: now + 2,
      nextSyncAt: now + 2,
      cardSyncedAt: null,
    });
    expect(winners(row)).toEqual(
      ['b', 'a', 'c'].map((userId) =>
        expect.objectContaining({
          userId,
          round: 1,
          state: 'won',
          drawnAt: now + 2,
          claimDeadline: now + 2 + 10 * minute,
        }),
      ),
    );
  });

  it('gives the last place to one of two entrants racing for it', () => {
    const row = open({ kind: 'drop', winnerCount: 2 });
    enterGiveaway(db, row, 'a', 1, now);

    // Both presses carry the row as it was read before either was handled.
    expect(enterGiveaway(db, row, 'b', 1, now + 1)).toMatchObject({ ended: true });
    expect(enterGiveaway(db, row, 'c', 1, now + 1)).toEqual({ kind: 'closed' });
    expect(giveawayWinnerIds(winners(row))).toEqual(['a', 'b']);
    expect(entrants(row)).toEqual(['a', 'b']);
  });

  it('pays a coin drop as it fills, with no claim window', () => {
    const row = open({ kind: 'drop', winnerCount: 2, coinPrize: 250, claimWithinMs: hour });
    enterAll(db, row, ['a', 'b'], now);

    expect(prizeRows().map(({ userId, delta, ref }) => ({ userId, delta, ref }))).toEqual([
      { userId: 'a', delta: 250, ref: row.id },
      { userId: 'b', delta: 250, ref: row.id },
    ]);
    expect(winners(row).map((winner) => winner.claimDeadline)).toEqual([null, null]);
  });
});

describe('recordDraw', () => {
  it('ends an open giveaway once, with its winners and claim deadlines', () => {
    const row = open({ winnerCount: 2, claimWithinMs: 10 * minute });
    enterAll(db, row, ['a', 'b', 'c'], now);
    updateGiveaway(db, row, { cardSyncedAt: now, accessFailures: 0 });

    const ended = recordDraw(
      db,
      row,
      { winners: ['c', 'a'], entryCount: 3, poolHash: 'abc' },
      now + 5,
    );
    expect(ended).toMatchObject({
      status: 'ended',
      round: 1,
      announcedRound: 0,
      entryCount: 3,
      poolHash: 'abc',
      drawnAt: now + 5,
      nextSyncAt: now + 5,
      cardSyncedAt: null,
    });
    expect(winners(row)).toEqual([
      expect.objectContaining({
        userId: 'c',
        round: 1,
        state: 'won',
        claimDeadline: now + 5 + 10 * minute,
      }),
      expect.objectContaining({
        userId: 'a',
        round: 1,
        state: 'won',
        claimDeadline: now + 5 + 10 * minute,
      }),
    ]);
    expect(nextClaimDeadline(db, row)).toBe(now + 5 + 10 * minute);

    expect(
      recordDraw(db, row, { winners: ['b'], entryCount: 3, poolHash: 'x' }, now + 6),
    ).toBeUndefined();
    expect(giveawayWinnerIds(winners(row))).toEqual(['c', 'a']);
    expect(read(row)?.poolHash).toBe('abc');
  });

  it('ends a giveaway nobody entered without winners', () => {
    const row = open();
    expect(recordDraw(db, row, { winners: [], entryCount: 0, poolHash: 'e' }, now)).toMatchObject({
      status: 'ended',
      round: 1,
    });
    expect(winners(row)).toEqual([]);
  });

  it('refuses a giveaway that is not open', () => {
    const row = open();
    cancelGiveaway(db, '10', row.id, now);
    expect(
      recordDraw(db, row, { winners: ['a'], entryCount: 1, poolHash: 'h' }, now),
    ).toBeUndefined();
    expect(winners(row)).toEqual([]);
  });

  it('pays every winner a coin prize in the same transaction, with no claim window', () => {
    const row = open({ winnerCount: 2, coinPrize: 500, claimWithinMs: hour });
    enterAll(db, row, ['a', 'b'], now);
    recordDraw(db, row, { winners: ['a', 'b'], entryCount: 2, poolHash: 'h' }, now);

    expect(db.select().from(wallets).all()).toEqual(
      ['a', 'b'].map((userId) =>
        expect.objectContaining({ guildId: '10', userId, balance: startingBalance + 500 }),
      ),
    );
    expect(prizeRows()).toHaveLength(2);
    expect(winners(row).map((winner) => winner.claimDeadline)).toEqual([null, null]);
    expect(nextClaimDeadline(db, row)).toBeNull();
  });

  it('records nothing when paying a winner fails', () => {
    const row = open({ winnerCount: 3, coinPrize: 500 });
    enterAll(db, row, ['a', 'b'], now);

    // The third winner repeats the first: their row clashes after both were paid.
    expect(() =>
      recordDraw(db, row, { winners: ['a', 'b', 'a'], entryCount: 2, poolHash: 'h' }, now),
    ).toThrow();
    expect(read(row)).toMatchObject({ status: 'open', round: 0, drawnAt: null });
    expect(winners(row)).toEqual([]);
    expect(db.select().from(wallets).all()).toEqual([]);
    expect(db.select().from(ledger).all()).toEqual([]);

    // A prize the economy refuses rolls the draw back just the same.
    const refused = open({ coinPrize: 0 }, '31');
    expect(() =>
      recordDraw(db, refused, { winners: ['a'], entryCount: 1, poolHash: 'h' }, now),
    ).toThrow(RangeError);
    expect(read(refused)).toMatchObject({ status: 'open', round: 0 });
    expect(winners(refused)).toEqual([]);
    expect(db.select().from(wallets).all()).toEqual([]);
  });
});

describe('rerolls', () => {
  it('replaces every current winner, claimed ones included, in the next round', () => {
    const row = drawn({ winnerCount: 2, claimWithinMs: hour }, ['a', 'b', 'c', 'd', 'e']);
    expect(claimPrize(db, row, 'a', now + 1)).toBe('claimed');

    const later = now + minute;
    const rerolled = recordReroll(
      db,
      row,
      { replaced: ['a', 'b'], winners: ['c', 'd'], poolHash: 'h2' },
      later,
    );
    expect(rerolled).toMatchObject({
      round: 2,
      poolHash: 'h2',
      nextSyncAt: later,
      cardSyncedAt: null,
      accessFailures: 0,
    });
    const rows = winners(row);
    expect(rows.map(({ userId, round, state }) => [userId, round, state])).toEqual([
      ['a', 1, 'replaced'],
      ['b', 1, 'replaced'],
      ['c', 2, 'won'],
      ['d', 2, 'won'],
    ]);
    expect(rows[0]).toMatchObject({ replacedAt: later, claimedAt: now + 1 });
    expect(rows[2]).toMatchObject({ drawnAt: later, claimDeadline: later + hour });
    expect(currentWinners(rows).map((winner) => winner.userId)).toEqual(['c', 'd']);
    expect(giveawayWinnerIds(rows, ['replaced'])).toEqual(['a', 'b']);
    // The next reroll's pool leaves out everyone ever drawn.
    expect(
      entrantPool(db, row, new Set(giveawayWinnerIds(rows, ['won', 'claimed', 'replaced']))),
    ).toEqual([{ userId: 'e', weight: 1 }]);
  });

  it('replaces only the winner named', () => {
    const row = drawn({ winnerCount: 2 }, ['a', 'b', 'c']);
    recordReroll(db, row, { replaced: ['b'], winners: ['c'], poolHash: 'h2' }, now);

    expect(giveawayWinnerIds(winners(row))).toEqual(['a', 'c']);
  });

  it('refuses a stale round, a non-winner, a repeat winner, coins, drops and running giveaways', () => {
    const row = drawn({ winnerCount: 1 }, ['a', 'b', 'c', 'd']);
    const second = recordReroll(db, row, { replaced: ['a'], winners: ['b'], poolHash: 'h2' }, now);
    expect(second?.round).toBe(2);
    markAnnounced(db, row, 2);

    // Read before the reroll above: the round moved on.
    expect(
      recordReroll(db, row, { replaced: ['b'], winners: ['c'], poolHash: 'x' }, now),
    ).toBeUndefined();
    const current = read(row) as Giveaway;
    expect(
      recordReroll(db, current, { replaced: ['c'], winners: ['d'], poolHash: 'x' }, now),
    ).toBeUndefined();
    expect(
      recordReroll(db, current, { replaced: ['a'], winners: ['d'], poolHash: 'x' }, now),
    ).toBeUndefined();
    expect(() =>
      recordReroll(db, current, { replaced: ['b'], winners: ['a'], poolHash: 'x' }, now),
    ).toThrow();
    expect(
      recordReroll(db, current, { replaced: [], winners: [], poolHash: 'x' }, now),
    ).toBeUndefined();
    expect(read(row)).toMatchObject({ round: 2, poolHash: 'h2' });
    expect(giveawayWinnerIds(winners(row))).toEqual(['b']);

    const coins = drawn({ coinPrize: 10 }, ['a', 'b'], '31');
    expect(
      recordReroll(db, coins, { replaced: ['a'], winners: ['b'], poolHash: 'x' }, now),
    ).toBeUndefined();
    const drop = open({ kind: 'drop', winnerCount: 1 }, '32');
    enterAll(db, drop, ['a', 'b'], now);
    const dropped = read(drop) as Giveaway;
    expect(
      recordReroll(db, dropped, { replaced: ['a'], winners: ['b'], poolHash: 'x' }, now),
    ).toBeUndefined();
    const running = open({}, '33');
    enterAll(db, running, ['a'], now);
    expect(
      recordReroll(db, running, { replaced: [], winners: ['a'], poolHash: 'x' }, now),
    ).toBeUndefined();
  });

  it('waits for each round to be announced before the next reroll', () => {
    const row = open({}, '30');
    enterAll(db, row, ['a', 'b', 'c', 'd'], now);
    const ended = recordDraw(db, row, { winners: ['a'], entryCount: 4, poolHash: 'h1' }, now);
    const reroll = (from: Giveaway, replaced: string, winner: string) =>
      recordReroll(db, from, { replaced: [replaced], winners: [winner], poolHash: 'h' }, now);

    expect(reroll(ended as Giveaway, 'a', 'b')).toBeUndefined();
    markAnnounced(db, row, 1);
    const second = reroll(read(row) as Giveaway, 'a', 'b');
    expect(second?.round).toBe(2);
    // A second press before round 2 is announced.
    expect(reroll(second as Giveaway, 'b', 'c')).toBeUndefined();
    expect(giveawayWinnerIds(winners(row))).toEqual(['b']);

    markAnnounced(db, row, 2);
    expect(reroll(read(row) as Giveaway, 'b', 'c')?.round).toBe(3);
    expect(giveawayWinnerIds(winners(row))).toEqual(['c']);
  });
});

describe('claims', () => {
  it('gives the last round that a claim redraw can reach no deadline', () => {
    const users = ['u0', 'u1', 'u2', 'u3', 'u4', 'u5'];
    let row = drawn({ claimWithinMs: hour }, users);
    let at = now;
    for (let round = 1; round <= giveaway.maxClaimRedraws; round++) {
      expect(winners(row).at(-1)).toMatchObject({ round, claimDeadline: at + hour });
      at += hour;
      const next = recordClaimRedraw(
        db,
        row,
        { replaced: [`u${round - 1}`], winners: [`u${round}`], poolHash: 'h' },
        at,
      );
      if (!next) throw new Error(`Could not redraw round ${round}`);
      row = next;
    }

    const last = giveaway.maxClaimRedraws + 1;
    expect(row.round).toBe(last);
    expect(canRedrawClaims(row)).toBe(false);
    expect(winners(row).at(-1)).toMatchObject({ round: last, state: 'won', claimDeadline: null });
    expect(nextClaimDeadline(db, row)).toBeNull();
    expect(expiredClaims(db, row, at + 100 * day)).toEqual([]);
    // They can still claim, at any time.
    expect(claimPrize(db, row, `u${last - 1}`, at + 100 * day)).toBe('claimed');
  });

  it('gives no deadline to winners of a reroll past the last redrawable round', () => {
    const users = ['u0', 'u1', 'u2', 'u3', 'u4', 'u5'];
    let row = drawn({ claimWithinMs: hour }, users);
    for (let round = 1; round <= giveaway.maxClaimRedraws; round++) {
      const next = recordReroll(
        db,
        row,
        { replaced: [`u${round - 1}`], winners: [`u${round}`], poolHash: 'h' },
        now,
      );
      if (!next) throw new Error(`Could not reroll round ${round}`);
      markAnnounced(db, next, next.round);
      row = read(next) as Giveaway;
    }

    expect(currentWinners(winners(row))).toEqual([
      expect.objectContaining({ round: giveaway.maxClaimRedraws + 1, claimDeadline: null }),
    ]);
  });

  it('lets a winner claim before the deadline, once', () => {
    const row = drawn({ winnerCount: 2, claimWithinMs: hour }, ['a', 'b', 'c']);
    updateGiveaway(db, row, { nextSyncAt: null, cardSyncedAt: now });

    expect(claimPrize(db, row, 'a', now + minute)).toBe('claimed');
    expect(claimPrize(db, row, 'a', now + 2 * minute)).toBe('already');
    expect(claimPrize(db, row, 'c', now + minute)).toBe('not-winner');
    expect(claimPrize(db, row, 'b', now + hour)).toBe('expired');
    expect(winners(row)[0]).toMatchObject({ state: 'claimed', claimedAt: now + minute });
    // The ended card shows the claim.
    expect(read(row)).toMatchObject({
      cardSyncedAt: null,
      nextSyncAt: now + minute + giveaway.debounceMs,
    });
  });

  it('refuses a claim for a giveaway that has not ended', () => {
    const row = open({ claimWithinMs: hour });
    enterAll(db, row, ['a'], now);
    expect(claimPrize(db, row, 'a', now)).toBe('closed');
  });

  it('wakes the runner at the earliest unclaimed deadline and lists the expired ones', () => {
    const row = drawn({ winnerCount: 2, claimWithinMs: hour }, ['a', 'b', 'c']);
    expect(nextClaimDeadline(db, row)).toBe(now + hour);
    expect(expiredClaims(db, row, now + hour - 1)).toEqual([]);

    claimPrize(db, row, 'a', now + 1);
    expect(expiredClaims(db, row, now + hour).map((winner) => winner.userId)).toEqual(['b']);
    claimPrize(db, row, 'b', now + 2);
    expect(nextClaimDeadline(db, row)).toBeNull();
  });

  it('redraws an expired winner in the next round with a fresh deadline', () => {
    const row = drawn({ winnerCount: 2, claimWithinMs: hour }, ['a', 'b', 'c', 'd']);
    claimPrize(db, row, 'a', now + 1);
    const at = now + hour;

    // Only an expired winner can be replaced.
    expect(
      recordClaimRedraw(db, row, { replaced: ['a'], winners: ['c'], poolHash: 'h2' }, at),
    ).toBeUndefined();
    const next = recordClaimRedraw(
      db,
      row,
      { replaced: ['b'], winners: ['c'], poolHash: 'h2' },
      at,
    );
    expect(next).toMatchObject({ round: 2, poolHash: 'h2', nextSyncAt: at, cardSyncedAt: null });
    expect(winners(row).map(({ userId, round, state }) => [userId, round, state])).toEqual([
      ['a', 1, 'claimed'],
      ['b', 1, 'replaced'],
      ['c', 2, 'won'],
    ]);
    expect(nextClaimDeadline(db, row)).toBe(at + hour);
    expect(claimPrize(db, row, 'b', at + 1)).toBe('expired');
    // Read before the redraw: refused.
    expect(
      recordClaimRedraw(db, row, { replaced: [], winners: [], poolHash: null }, at + 2 * hour),
    ).toBeUndefined();
    expect(
      recordClaimRedraw(
        db,
        next as Giveaway,
        { replaced: ['c'], winners: ['d'], poolHash: 'h3' },
        at + hour,
      ),
    ).toMatchObject({ round: 3 });
  });

  it('keeps expired winners nobody can replace, with no deadline left to retry', () => {
    const row = drawn({ winnerCount: 3, claimWithinMs: hour }, ['a', 'b', 'c', 'd']);
    const at = now + hour;
    expect(
      recordClaimRedraw(db, row, { replaced: [], winners: [], poolHash: null }, at - 1),
    ).toBeUndefined();

    // One replacement for three expired places: the other two stay.
    const next = recordClaimRedraw(
      db,
      row,
      { replaced: ['a'], winners: ['d'], poolHash: 'h2' },
      at,
    );
    expect(next?.round).toBe(2);
    expect(
      winners(row).map(({ userId, state, claimDeadline }) => [userId, state, claimDeadline]),
    ).toEqual([
      ['a', 'replaced', at],
      ['b', 'won', null],
      ['c', 'won', null],
      ['d', 'won', at + hour],
    ]);
    expect(nextClaimDeadline(db, row)).toBe(at + hour);

    // The redraws ran out: the last expired winner is kept the same way.
    const kept = recordClaimRedraw(
      db,
      next as Giveaway,
      { replaced: [], winners: [], poolHash: null },
      at + hour,
    );
    expect(kept).toMatchObject({
      round: 2,
      poolHash: 'h2',
      nextSyncAt: at + hour,
      cardSyncedAt: null,
    });
    expect(expiredClaims(db, row, at + 2 * hour)).toEqual([]);
    expect(nextClaimDeadline(db, row)).toBeNull();
    expect(claimPrize(db, row, 'd', at + 2 * hour)).toBe('claimed');
  });

  it('allows as many claim redraws as configured', () => {
    expect(canRedrawClaims({ round: 1 })).toBe(true);
    expect(canRedrawClaims({ round: giveaway.maxClaimRedraws })).toBe(true);
    expect(canRedrawClaims({ round: giveaway.maxClaimRedraws + 1 })).toBe(false);
  });
});

describe('announcements and DMs', () => {
  it('only moves the announced round forward', () => {
    const row = drawn({}, ['a']);
    markAnnounced(db, row, 1);
    markAnnounced(db, row, 0);
    expect(read(row)?.announcedRound).toBe(1);
  });

  it('stamps a DM once', () => {
    const row = drawn({}, ['a']);
    expect(markDmAttempted(db, row, 'a', now)).toBe(true);
    expect(markDmAttempted(db, row, 'a', now + 1)).toBe(false);
    expect(markDmAttempted(db, row, 'b', now)).toBe(false);
    expect(winners(row)[0]?.dmAt).toBe(now);
  });
});

describe('sync scheduling', () => {
  it('debounces card refreshes, never pushing one later', () => {
    const row = open();
    updateGiveaway(db, row, { nextSyncAt: now + recount });

    requestGiveawayRefresh(db, '10', '30', now);
    expect(read(row)?.nextSyncAt).toBe(now + giveaway.debounceMs);
    requestGiveawayRefresh(db, '10', '30', now + 1000);
    expect(read(row)?.nextSyncAt).toBe(now + giveaway.debounceMs);
    requestGiveawayRefresh(db, '11', '30', now - 1000);
    expect(read(row)?.nextSyncAt).toBe(now + giveaway.debounceMs);
  });

  it('spaces the edits of a card older than an hour', () => {
    const postedAt = now - 2 * hour;
    const old = open({}, snowflakeAt(postedAt));
    updateGiveaway(db, old, { nextSyncAt: now + recount, cardSyncedAt: now - minute });
    requestGiveawayCardRefresh(db, old, now);
    expect(read(old)?.nextSyncAt).toBe(now - minute + giveaway.oldCardRefreshMs);

    const young = open({}, snowflakeAt(now - 10 * minute));
    updateGiveaway(db, young, { nextSyncAt: now + recount, cardSyncedAt: now - minute });
    requestGiveawayRefresh(db, '10', young.messageId as string, now);
    expect(read(young)?.nextSyncAt).toBe(now + giveaway.debounceMs);

    const neverEdited = open({}, snowflakeAt(postedAt + 1));
    updateGiveaway(db, neverEdited, { nextSyncAt: now + recount, cardSyncedAt: null });
    requestGiveawayCardRefresh(db, neverEdited, now);
    expect(read(neverEdited)?.nextSyncAt).toBe(now + giveaway.debounceMs);
  });

  it('leaves ended and unreachable giveaways alone', () => {
    const ended = drawn({}, ['a']);
    updateGiveaway(db, ended, { nextSyncAt: null });
    const blocked = open({}, '31');
    updateGiveaway(db, blocked, { nextSyncAt: now + hour, accessFailures: 1 });

    requestGiveawayCardRefresh(db, ended, now);
    requestGiveawayCardRefresh(db, blocked, now);
    expect(read(ended)?.nextSyncAt).toBeNull();
    expect(read(blocked)?.nextSyncAt).toBe(now + hour);
  });

  it('runs every pending sync at startup, keeping scheduled giveaways for their start', () => {
    const running = open();
    updateGiveaway(db, running, { nextSyncAt: now + hour });
    const scheduled = queue({ creationId: '2', startsAt: now + day });
    const overdue = queue({ creationId: '3', startsAt: now + minute });
    const done = drawn({}, ['a'], '31');
    updateGiveaway(db, done, { nextSyncAt: null });
    const blocked = open({}, '32');
    updateGiveaway(db, blocked, { nextSyncAt: now + hour, accessFailures: 2 });

    refreshPendingGiveaways(db, now + 2 * minute);
    expect(read(running)?.nextSyncAt).toBe(now + 2 * minute);
    expect(read(scheduled)?.nextSyncAt).toBe(now + day);
    expect(read(overdue)?.nextSyncAt).toBe(now + 2 * minute);
    expect(read(done)?.nextSyncAt).toBeNull();
    expect(read(blocked)?.nextSyncAt).toBe(now + hour);
  });

  it('lists due giveaways, open ones past their end first', () => {
    const waiting = open({}, '30', now + hour);
    updateGiveaway(db, waiting, { nextSyncAt: now - 10 * minute });
    const ending = open({}, '31', now - 1);
    updateGiveaway(db, ending, { nextSyncAt: now });
    const scheduled = queue({ creationId: '2', startsAt: now + minute });
    const notYet = open({}, '32', now + hour);
    updateGiveaway(db, notYet, { nextSyncAt: now + 1 });

    expect(dueGiveaways(db, now, 10).map((row) => row.id)).toEqual([ending.id, waiting.id]);
    expect(dueGiveaways(db, now + minute, 10).map((row) => row.id)).toEqual([
      ending.id,
      waiting.id,
      notYet.id,
      scheduled.id,
    ]);
    expect(dueGiveaways(db, now, 1).map((row) => row.id)).toEqual([ending.id]);
  });
});

describe('staff actions', () => {
  it('ends an open giveaway now, once', () => {
    const row = open();
    updateGiveaway(db, row, { cardSyncedAt: now - minute, nextSyncAt: now + hour });

    expect(endGiveawayNow(db, row, now + 5)).toMatchObject({
      endsAt: now + 5,
      nextSyncAt: now + 5,
      cardSyncedAt: null,
      durationMs: hour,
      status: 'open',
    });
    expect(endGiveawayNow(db, row, now + 6)).toBeUndefined();
    expect(endGiveawayNow(db, drawn({}, ['a'], '31'), now)).toBeUndefined();
  });

  it('cancels a live giveaway, keeping its entries and a scheduled one unposted', () => {
    const scheduled = queue({ startsAt: now + hour });
    const running = open({}, '31');
    enterAll(db, running, ['a'], now);
    updateGiveaway(db, running, { cardSyncedAt: now });

    expect(cancelGiveaway(db, '10', scheduled.id, now)).toMatchObject({
      status: 'cancelled',
      startsAt: now + hour,
      messageId: null,
      nextSyncAt: now,
    });
    expect(cancelGiveaway(db, '10', running.id, now)).toMatchObject({
      status: 'cancelled',
      nextSyncAt: now,
      cardSyncedAt: null,
    });
    expect(entrants(running)).toEqual(['a']);
    expect(cancelGiveaway(db, '10', running.id, now)).toBeUndefined();
    expect(cancelGiveaway(db, '11', drawn({}, ['a'], '32').id, now)).toBeUndefined();
    expect(cancelGiveaway(db, '10', 3, now)).toBeUndefined();
  });

  it('edits an open giveaway and re-renders its card', () => {
    const row = open({ winnerCount: 2 });
    updateGiveaway(db, row, { cardSyncedAt: now, nextSyncAt: now + hour });

    const edited = editGiveaway(
      db,
      '10',
      row.id,
      {
        prize: 'Nitro Basic',
        description: 'New',
        winnerCount: 3,
        endsAt: now + day,
        repeatEveryMs: 7 * day,
      },
      now + 1,
    );
    expect(edited).toMatchObject({
      prize: 'Nitro Basic',
      description: 'New',
      winnerCount: 3,
      endsAt: now + day,
      durationMs: hour,
      repeatEveryMs: 7 * day,
      cardSyncedAt: null,
      nextSyncAt: now + 1,
    });
    expect(
      editGiveaway(db, '10', row.id, { description: null, repeatEveryMs: null }, now + 2),
    ).toMatchObject({
      description: null,
      repeatEveryMs: null,
      prize: 'Nitro Basic',
    });
  });

  it('refuses edits after the end, a past end and a new winner count for a drop', () => {
    const row = open({}, '30', now + minute);
    expect(editGiveaway(db, '10', row.id, { endsAt: now }, now)).toBeUndefined();
    expect(editGiveaway(db, '10', row.id, { prize: 'Late' }, now + minute)).toBeUndefined();
    expect(editGiveaway(db, '10', drawn({}, ['a'], '31').id, { prize: 'x' }, now)).toBeUndefined();
    expect(editGiveaway(db, '10', 99, { prize: 'x' }, now)).toBeUndefined();

    const drop = open({ kind: 'drop', winnerCount: 3 }, '32');
    expect(editGiveaway(db, '10', drop.id, { winnerCount: 4 }, now)).toBeUndefined();
    expect(editGiveaway(db, '10', drop.id, { winnerCount: 3, prize: 'Key' }, now)).toMatchObject({
      prize: 'Key',
    });
    expect(read(row)?.prize).toBe('Nitro');
  });

  it('edits a scheduled giveaway, its new end setting the duration it will run', () => {
    const row = queue({ startsAt: now + hour });
    const edited = editGiveaway(db, '10', row.id, { endsAt: now + 3 * hour, prize: 'Later' }, now);
    expect(edited).toMatchObject({
      prize: 'Later',
      durationMs: 3 * hour,
      endsAt: null,
      status: 'scheduled',
      nextSyncAt: now + hour,
    });
  });

  it('marks a giveaway whose post was deleted as deleted, unless it ended', () => {
    const running = open();
    const ended = drawn({}, ['a'], '31');
    cancelGiveawayPosts(db, '10', ['30', '31']);

    expect(read(running)).toMatchObject({ status: 'deleted', nextSyncAt: null });
    expect(read(ended)?.status).toBe('ended');
  });
});

describe('spawnRepeat', () => {
  it('queues the next run once, with the same settings and rules and no entries', () => {
    const openedAt = now - hour;
    const options: GiveawayOptions = {
      winnerCount: 2,
      description: 'Weekly',
      sponsorId: '7',
      pingRoleId: 'p',
      winnerRoleId: 'w',
      minAccountAgeMs: day,
      minMemberAgeMs: hour,
      boostersOnly: true,
      loyalty: true,
      requireAllRoles: true,
      claimWithinMs: hour,
      repeatEveryMs: 7 * day,
      durationMs: 2 * hour,
      roles: {
        requiredRoleIds: ['r'],
        blockedRoleIds: ['b'],
        bypassRoleIds: ['y'],
        bonus: [{ roleId: 'x', bonus: 2 }],
      },
    };
    const row = openGiveaway(
      db,
      '10',
      '20',
      snowflakeAt(openedAt),
      'Nitro',
      '2',
      now,
      openedAt,
      options,
    );
    enterAll(db, row, ['a', 'b', 'c'], openedAt);
    const ended = recordDraw(
      db,
      row,
      { winners: ['a', 'b'], entryCount: 3, poolHash: 'h' },
      now,
    ) as Giveaway;

    const next = spawnRepeat(db, ended, now + 5);
    expect(next).toMatchObject({
      id: row.id + 1,
      guildId: '10',
      channelId: '20',
      hostId: '2',
      prize: 'Nitro',
      kind: 'classic',
      status: 'scheduled',
      startsAt: openedAt + 7 * day,
      nextSyncAt: openedAt + 7 * day,
      durationMs: 2 * hour,
      messageId: null,
      endsAt: null,
      round: 0,
      repeatedAt: null,
      ...Object.fromEntries(Object.entries(options).filter(([key]) => key !== 'roles')),
    });
    expect(snowflakeTime(next?.creationId ?? null)).toBe(now + 5);
    expect(giveawayRules(db, '10', next?.id ?? 0)).toEqual(giveawayRules(db, '10', row.id));
    expect(countEntrants(db, next as Giveaway)).toBe(0);
    expect(winners(next as Giveaway)).toEqual([]);
    expect(read(row)?.repeatedAt).toBe(now + 5);

    expect(spawnRepeat(db, ended, now + 6)).toBeUndefined();
    expect(db.select().from(giveaways).all()).toHaveLength(2);
  });

  it('starts the next run at once when its time has passed', () => {
    const openedAt = now - 2 * day;
    const row = openGiveaway(db, '10', '20', snowflakeAt(openedAt), 'Nitro', '2', now, openedAt, {
      repeatEveryMs: day,
      kind: 'drop',
      coinPrize: 50,
    });
    const ended = recordDraw(
      db,
      row,
      { winners: [], entryCount: 0, poolHash: null },
      now,
    ) as Giveaway;

    expect(spawnRepeat(db, ended, now)).toMatchObject({
      startsAt: now,
      status: 'scheduled',
      kind: 'drop',
      coinPrize: 50,
    });
  });

  it('repeats only an ended repeating giveaway', () => {
    expect(spawnRepeat(db, drawn({}, ['a']), now)).toBeUndefined();
    const running = open({ repeatEveryMs: day }, '31');
    expect(spawnRepeat(db, running, now)).toBeUndefined();
    cancelGiveaway(db, '10', running.id, now);
    expect(spawnRepeat(db, running, now)).toBeUndefined();
    expect(db.select().from(giveaways).all()).toHaveLength(2);
  });
});

describe('reading giveaways', () => {
  it('lists live giveaways and those the bot cannot reach', () => {
    const scheduled = queue({ startsAt: now + 2 * hour });
    const publishing = queue({ creationId: '2' });
    const running = open({}, '31', now + hour);
    const blocked = drawn({}, ['a'], '32');
    updateGiveaway(db, blocked, { accessFailures: 1 });
    drawn({}, ['a'], '33');
    const gone = open({}, '34');
    cancelGiveawayPosts(db, '10', ['34']);
    queue({ creationId: '5', guildId: '11' });

    expect(gone.status).toBe('open');
    expect(activeGiveaways(db, '10').map((row) => row.id)).toEqual([
      publishing.id,
      running.id,
      blocked.id,
      scheduled.id,
    ]);
  });

  it('searches by prize or number, newest first, within a server and status', () => {
    const first = queue({ prize: 'Nitro 100% off' });
    const second = queue({ creationId: '2', prize: 'Steam key' });
    const third = queue({ creationId: '3', prize: 'nitro_basic' });
    cancelGiveaway(db, '10', third.id, now);
    queue({ creationId: '4', guildId: '11', prize: 'Nitro' });

    const ids = (search: Parameters<typeof searchGiveaways>[2]) =>
      searchGiveaways(db, '10', search).map((row) => row.id);
    expect(ids({ limit: 10 })).toEqual([third.id, second.id, first.id]);
    expect(ids({ text: 'NITRO', limit: 10 })).toEqual([third.id, first.id]);
    expect(ids({ text: '100%', limit: 10 })).toEqual([first.id]);
    expect(ids({ text: '_', limit: 10 })).toEqual([third.id]);
    expect(ids({ text: '#2', limit: 10 })).toEqual([second.id]);
    expect(ids({ text: 'nitro', statuses: ['publishing'], limit: 10 })).toEqual([first.id]);
    expect(ids({ limit: 1 })).toEqual([third.id]);
  });
});

describe('pruneGiveawayEntries', () => {
  it('deletes only the entries of giveaways finished before the cutoff', () => {
    const old = drawn({}, ['a', 'b'], '30');
    const recent = open({}, '31');
    enterAll(db, recent, ['a'], now);
    recordDraw(db, recent, { winners: ['a'], entryCount: 1, poolHash: 'h' }, now + day);
    const running = open({}, '32', now + 2 * day);
    enterAll(db, running, ['a'], now);
    const cancelled = open({}, '33', now + hour);
    enterAll(db, cancelled, ['c'], now);
    cancelGiveaway(db, '10', cancelled.id, now);

    expect(pruneGiveawayEntries(db, now + hour + 1)).toBe(3);
    expect(entrants(old)).toEqual([]);
    expect(entrants(cancelled)).toEqual([]);
    expect(entrants(recent)).toEqual(['a']);
    expect(entrants(running)).toEqual(['a']);
    expect(giveawayWinnerIds(winners(old))).toEqual(['a']);
    expect(read(old)?.entryCount).toBe(2);
    expect(pruneGiveawayEntries(db, now + hour + 1)).toBe(0);
    expect(
      db
        .select()
        .from(giveawayEntries)
        .where(and(eq(giveawayEntries.guildId, '10'), eq(giveawayEntries.giveawayId, recent.id)))
        .all(),
    ).toHaveLength(1);
  });
});
