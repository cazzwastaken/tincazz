import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { socialActions, wallets } from '../src/db/schema.js';
import { purgeGuild } from '../src/features/guilds/index.js';
import {
  actionNames,
  countAction,
  countedSides,
  countLine,
  newestActionAt,
  pairCounts,
  pairStatsText,
  purgeMemberActions,
  recordAction,
  socialLimits,
  staleActionUsers,
} from '../src/features/social/index.js';
import { testDatabase } from './support/db.js';

let db: Db;
beforeEach(() => {
  db = testDatabase();
});

const hug = (now: number, fromUserId = 'a', toUserId = 'b', guildId = 'g') =>
  recordAction(db, { guildId, action: 'hug', fromUserId, toUserId, now });

describe('recordAction', () => {
  it('counts from 1, at most once per cooldown for the same pair and action', () => {
    const t0 = 1_000_000;
    expect(hug(t0)).toEqual({ count: 1, counted: true });
    expect(hug(t0 + 1)).toEqual({ count: 1, counted: false });
    expect(hug(t0 + socialLimits.countCooldownMs - 1)).toEqual({ count: 1, counted: false });
    expect(hug(t0 + socialLimits.countCooldownMs)).toEqual({ count: 2, counted: true });
  });

  it('keeps directions, actions and servers apart', () => {
    hug(0);
    expect(hug(1, 'b', 'a')).toEqual({ count: 1, counted: true });
    expect(hug(2, 'a', 'b', 'other')).toEqual({ count: 1, counted: true });
    expect(
      recordAction(db, { guildId: 'g', action: 'bonk', fromUserId: 'a', toUserId: 'b', now: 3 }),
    ).toEqual({ count: 1, counted: true });
    expect(db.select().from(socialActions).all()).toHaveLength(4);
  });

  it('never counts more than once per cooldown, however often it is used', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 10 * 60_000 }), { maxLength: 60 }),
        (times) => {
          const fresh = testDatabase();
          const sorted = [...times].sort((x, y) => x - y);
          let last = Number.NEGATIVE_INFINITY;
          let expected = 0;
          for (const now of sorted) {
            const result = recordAction(fresh, {
              guildId: 'g',
              action: 'poke',
              fromUserId: 'a',
              toUserId: 'b',
              now,
            });
            if (now - last >= socialLimits.countCooldownMs) {
              expected++;
              last = now;
            }
            expect(result.count).toBe(expected);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe('pairCounts and stats', () => {
  it('lists both directions by action in action order', () => {
    hug(0);
    hug(socialLimits.countCooldownMs);
    hug(0, 'b', 'a');
    recordAction(db, { guildId: 'g', action: 'slap', fromUserId: 'b', toUserId: 'a', now: 0 });
    recordAction(db, { guildId: 'g', action: 'slap', fromUserId: 'a', toUserId: 'c', now: 0 });
    expect(pairCounts(db, 'g', 'a', 'b')).toEqual([
      { action: 'hug', given: 2, received: 1 },
      { action: 'slap', given: 0, received: 1 },
    ]);
    expect(pairCounts(db, 'other', 'a', 'b')).toEqual([]);
  });

  it('reads self-actions when both are the same member', () => {
    hug(0, 'a', 'a');
    expect(pairCounts(db, 'g', 'a', 'a')).toEqual([{ action: 'hug', given: 1, received: 0 }]);
  });

  it('writes the stats card', () => {
    const a = { id: 'a', name: 'Alice', avatarUrl: '' };
    const b = { id: 'b', name: 'Bob', avatarUrl: '' };
    expect(pairStatsText(a, b, [])).toBe('### 💞 Alice and Bob\nNothing yet. Try `/act hug`!');
    expect(pairStatsText(a, b, [{ action: 'hug', given: 1200, received: 3 }])).toBe(
      '### 💞 Alice and Bob\n🤗 **Hugs**: Alice → Bob **1,200** · Bob → Alice **3**',
    );
    expect(pairStatsText(a, a, [{ action: 'bonk', given: 2, received: 0 }])).toBe(
      '### 💞 Alice to themselves\n🔨 **Bonks**: 2',
    );
  });
});

describe('count lines', () => {
  const names = { actor: 'Alice', target: 'Bob', bot: 'Tincazz' };

  it('says first, then the running total', () => {
    expect(countLine('hug', 'pair', names, 1)).toBe('-# First hug from Alice to Bob!');
    expect(countLine('hug', 'pair', names, 12)).toBe("-# That's 12 hugs from Alice to Bob.");
    expect(countLine('highfive', 'to-bot', names, 3)).toBe(
      "-# That's 3 high fives from Alice to Bob.",
    );
    expect(countLine('slap', 'self', names, 1)).toBe('-# First slap Alice gave themselves.');
    expect(countLine('hug', 'self-bot', names, 4)).toBe("-# That's 4 hugs Alice gave themselves.");
    // A repeat inside the cooldown is not the first one again.
    expect(countLine('kiss', 'pair', names, 1, false)).toBe("-# That's 1 kiss from Alice to Bob.");
  });

  it('counts a self-action as the actor to themselves, the bot standing in included', () => {
    const alice = { id: 'a', name: 'Alice', avatarUrl: '', member: true };
    const bot = { id: 'z', name: 'Tincazz', avatarUrl: '', bot: true, member: true };
    countAction({ db, guildId: 'g', now: 0 }, 'hug', alice, alice, bot);
    expect(pairCounts(db, 'g', 'a', 'a')).toEqual([{ action: 'hug', given: 1, received: 0 }]);
    expect(pairCounts(db, 'g', 'a', 'z')).toEqual([]);
  });

  it('counts only between current members, never a bot', () => {
    const alice = { id: 'a', name: 'Alice', avatarUrl: '', member: true };
    const bob = { id: 'b', name: 'Bob', avatarUrl: '', member: true };
    const gone = { id: 'g', name: 'Gone', avatarUrl: '', member: false };
    const otherBot = { id: 'o', name: 'Other', avatarUrl: '', bot: true, member: true };
    const tincazz = { id: 'z', name: 'Tincazz', avatarUrl: '', bot: true, member: true };
    expect(countedSides('pair', alice, bob)).toEqual({ from: 'a', to: 'b' });
    expect(countedSides('pair', alice, gone)).toBeNull();
    expect(countedSides('pair', alice, otherBot)).toBeNull();
    expect(countedSides('to-bot', alice, tincazz)).toBeNull();
    expect(countedSides('pair', gone, bob)).toBeNull();
    // Self-actions count to the actor, the bot standing in included.
    expect(countedSides('self', alice, alice)).toEqual({ from: 'a', to: 'a' });
    expect(countedSides('self-bot', alice, alice)).toEqual({ from: 'a', to: 'a' });
    expect(countAction({ db, guildId: 'g', now: 0 }, 'hug', alice, gone, tincazz)).toBeNull();
    expect(db.select().from(socialActions).all()).toEqual([]);
  });

  it('has words for every action', () => {
    for (const action of actionNames) {
      expect(countLine(action, 'pair', names, 2)).toMatch(/^-# That's 2 \S/);
    }
  });
});

describe('cleanup', () => {
  it("purgeMemberActions removes a member's rows both ways in one server", () => {
    hug(0, 'a', 'b');
    hug(0, 'b', 'a');
    hug(0, 'b', 'c');
    hug(0, 'a', 'b', 'other');
    purgeMemberActions(db, 'g', 'a');
    expect(
      db
        .select()
        .from(socialActions)
        .all()
        .map((r) => `${r.guildId}:${r.fromUserId}>${r.toUserId}`)
        .sort(),
    ).toEqual(['g:b>c', 'other:a>b']);
  });

  it('staleActionUsers finds wallet-less, absent users whose newest count is old', () => {
    hug(10, 'old', 'member'); // old is gone and wallet-less: stale
    hug(10, 'member', 'recent');
    hug(500, 'recent', 'member'); // recent has a newer count: not stale yet
    hug(10, 'walleted', 'member'); // has a wallet: purged with it instead
    hug(10, 'old', 'x', 'other'); // another server
    db.insert(wallets).values({ guildId: 'g', userId: 'walleted', balance: 0, createdAt: 0 }).run();
    const present = new Set(['member']);
    expect(staleActionUsers(db, 'g', present, 100)).toEqual(['old']);
    expect(staleActionUsers(db, 'g', present, 1000)).toEqual(['old', 'recent']);
    expect(staleActionUsers(db, 'g', new Set(['member', 'old']), 100)).toEqual([]);
  });

  it('staleActionUsers lists the stalest first, then by ID', () => {
    hug(30, 'a', 'member');
    hug(10, 'z', 'member');
    hug(20, 'm', 'member');
    hug(10, 'b', 'member');
    expect(staleActionUsers(db, 'g', new Set(['member']), 100)).toEqual(['b', 'z', 'm', 'a']);
  });

  it('newestActionAt reads the newest count given or received in that server', () => {
    hug(10, 'a', 'b');
    hug(40, 'c', 'a');
    hug(90, 'a', 'b', 'other');
    expect(newestActionAt(db, 'g', 'a')).toBe(40);
    expect(newestActionAt(db, 'g', 'nobody')).toBeUndefined();
  });

  it("purgeGuild removes a departed server's counts", () => {
    hug(0, 'a', 'b');
    hug(0, 'a', 'b', 'other');
    purgeGuild(db, 'g');
    expect(
      db
        .select()
        .from(socialActions)
        .all()
        .map((r) => r.guildId),
    ).toEqual(['other']);
  });
});
