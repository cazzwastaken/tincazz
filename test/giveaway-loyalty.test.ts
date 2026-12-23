import { container } from '@sapphire/framework';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db/index.js';
import { ledger } from '../src/db/schema.js';
import { giveaway, maxLoyaltyEntries } from '../src/features/giveaways/config.js';
import { poolFingerprint } from '../src/features/giveaways/draw.js';
import { detailsButton, enterGiveawayButton } from '../src/features/giveaways/interactions.js';
import {
  drawPool,
  drawTotals,
  type LoyaltyWindow,
  loyaltyBonus,
  loyaltyWindow,
  memberLoyalty,
} from '../src/features/giveaways/loyalty.js';
import { rerollGiveaway } from '../src/features/giveaways/reroll.js';
import { syncGiveaway } from '../src/features/giveaways/runner.js';
import {
  endGiveawayNow,
  enterGiveaway,
  type Giveaway,
  getGiveaway,
  giveawayWinners,
  markAnnounced,
} from '../src/features/giveaways/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { fakeGiveawayDiscord, snowflakeAt } from './support/giveaway-discord.js';
import { type GiveawayOptions, openGiveaway } from './support/giveaways.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const openedAt = Date.UTC(2026, 9, 15);
const endsAt = openedAt + 10 * hour;
const year = 365 * day;

let db: Db;

beforeEach(() => {
  db = testDatabase();
  container.db = db;
  container.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
});

function open(options: GiveawayOptions = {}): Giveaway {
  return openGiveaway(db, '10', '20', snowflakeAt(openedAt), 'Nitro', '2', endsAt, openedAt, {
    durationMs: endsAt - openedAt,
    loyalty: true,
    ...options,
  });
}

/** `count` ledger rows a minute apart from `from`, chat rewards unless told otherwise. */
function chat(
  userId: string,
  count: number,
  from: number,
  { guildId = '10', reason = 'chat' as 'chat' | 'collect' } = {},
) {
  const rows = Array.from({ length: count }, (_, n) => ({
    guildId,
    userId,
    delta: 5,
    balanceAfter: 5,
    reason,
    createdAt: from + n * minute,
  }));
  for (let at = 0; at < rows.length; at += 500) {
    db.insert(ledger)
      .values(rows.slice(at, at + 500))
      .run();
  }
}

describe('loyaltyBonus', () => {
  const window: LoyaltyWindow = { openedAt, until: endsAt, duringTarget: 10 };
  const bonus = (joinedAt: number | null, messages: number, during: number) =>
    loyaltyBonus({ joinedAt, messages, during }, window).total;

  it('ranks regulars over newcomers, and a silent new member still has their entry', () => {
    const newSilent = bonus(endsAt, 0, 0);
    const newSpammer = bonus(endsAt - hour, 50, 50);
    const lurker = bonus(endsAt - year, 0, 0);
    const pastRegular = bonus(endsAt - year, 1000, 0);
    const regular = bonus(endsAt - year, 1000, 10);
    expect([newSilent, newSpammer, lurker, pastRegular, regular]).toEqual([0, 63, 80, 140, 200]);
    expect(maxLoyaltyEntries).toBe(2);
  });

  it('gives no time share without a join date', () => {
    expect(bonus(null, 0, 0)).toBe(0);
  });

  it('stays whole, within bounds, and never falls as any part grows', async () => {
    const count = fc.nat(100_000);
    const age = fc.integer({ min: -day, max: 10 * year });
    await fc.assert(
      fc.property(age, count, count, age, count, count, (a, m, d, moreA, moreM, moreD) => {
        const low = bonus(endsAt - a, m, d);
        const high = bonus(endsAt - Math.max(a, moreA), Math.max(m, moreM), Math.max(d, moreD));
        expect(Number.isSafeInteger(low)).toBe(true);
        expect(low).toBeGreaterThanOrEqual(0);
        expect(high).toBeGreaterThanOrEqual(low);
        expect(high).toBeLessThanOrEqual(maxLoyaltyEntries * giveaway.loyalty.unit);
      }),
    );
  });

  it('asks for more messages in a longer giveaway, within bounds', () => {
    const target = (durationMs: number) =>
      loyaltyWindow({ messageId: null, endsAt: openedAt + durationMs, durationMs }, openedAt)
        .duringTarget;
    expect([minute, 10 * hour, 30 * day].map(target)).toEqual([5, 10, 50]);
  });
});

describe('counting messages', () => {
  it("counts only this member's chat here, up to the end, and what came after the opening", () => {
    const row = open();
    chat('a', 100, openedAt - day);
    chat('a', 5, openedAt + hour);
    chat('a', 40, endsAt + minute);
    chat('a', 40, openedAt + hour, { reason: 'collect' });
    chat('a', 40, openedAt + hour, { guildId: '11' });
    chat('b', 40, openedAt + hour);
    expect(memberLoyalty(db, row, 'a', null, endsAt + day)).toEqual({
      tenure: 0,
      messages: 6,
      during: 30,
      total: 36,
    });
  });

  it('is nothing in a giveaway without the bonus', () => {
    const row = open({ loyalty: false });
    chat('a', 1000, openedAt - 10 * day);
    enterGiveaway(db, row, 'a', 3, openedAt, openedAt - year);
    expect(memberLoyalty(db, row, 'a', openedAt - year, endsAt)).toBeNull();
    expect(drawPool(db, row, endsAt)).toEqual([{ userId: 'a', weight: 3 }]);
    expect(drawTotals(db, row, endsAt)).toEqual({ entrants: 1, entries: 3 });
  });
});

describe('drawPool', () => {
  it('adds the bonus to the entries, the same for one member as for the pool', () => {
    const row = open();
    chat('old', 1000, openedAt - 10 * day);
    chat('old', 10, openedAt + hour);
    enterGiveaway(db, row, 'new', 1, openedAt, endsAt);
    enterGiveaway(db, row, 'old', 1, openedAt + 1, endsAt - year);
    enterGiveaway(db, row, 'booster', 6, openedAt + 2, null);
    expect(drawPool(db, row, endsAt)).toEqual([
      { userId: 'new', weight: 100 },
      { userId: 'old', weight: 300 },
      { userId: 'booster', weight: 600 },
    ]);
    expect(memberLoyalty(db, row, 'old', endsAt - year, endsAt)?.total).toBe(200);
    expect(drawTotals(db, row, endsAt)).toEqual({ entrants: 3, entries: 10 });
    expect(drawPool(db, row, endsAt, new Set(['old'])).map((entry) => entry.userId)).toEqual([
      'new',
      'booster',
    ]);
  });

  it('counts from the partial chat index alone, for a member and for the pool', () => {
    const row = open();
    const prepare = vi.spyOn(db.$client, 'prepare');
    memberLoyalty(db, row, 'a', null, endsAt);
    drawPool(db, row, endsAt);
    const counting = prepare.mock.calls.map(([query]) => query).filter((q) => q.includes('ledger'));
    prepare.mockRestore();
    expect(counting).toHaveLength(2);
    for (const query of counting) {
      const params = Array.from({ length: query.split('?').length - 1 }, () => 1);
      const plan = db.$client.prepare(`explain query plan ${query}`).all(...params) as {
        detail: string;
      }[];
      const reads = plan.map((step) => step.detail).filter((detail) => /\bchat\b/.test(detail));
      expect(reads).toHaveLength(2);
      for (const read of reads) expect(read).toContain('USING COVERING INDEX ledger_chat_idx');
    }
  });

  it('keeps the bonuses added up for a minute in a large giveaway, never the entries', () => {
    const row = open();
    const { totalsCacheEntrants: size, totalsCacheMs } = giveaway.loyalty;
    for (let n = 0; n < size; n++) enterGiveaway(db, row, `u${n}`, 1, openedAt, null);
    const at = openedAt + 2 * hour;
    expect(drawTotals(db, row, at)).toEqual({ entrants: size, entries: size });
    chat('u0', 10, openedAt);
    enterGiveaway(db, row, 'late', 2, at, null);
    expect(drawTotals(db, row, at + 1)).toEqual({ entrants: size + 1, entries: size + 2 });
    expect(drawTotals(db, row, at + totalsCacheMs)).toEqual({
      entrants: size + 1,
      entries: size + 2.6,
    });
  });
});

describe('draw and reroll', () => {
  it('draws from the loyalty weights, and a later reroll weighs everyone as the draw did', async () => {
    let clock = endsAt;
    const api = fakeGiveawayDiscord(() => clock);
    const row = open();
    api.seed(row.messageId as string, '20');
    const users = ['101', '102', '103'];
    for (const [index, userId] of users.entries()) {
      enterGiveaway(db, row, userId, 1, openedAt + index, openedAt - (index * year) / 4);
      chat(userId, index * 4, openedAt + hour);
    }
    api.join(...users);
    const pool = drawPool(db, row, endsAt);
    expect(new Set(pool.map((entry) => entry.weight)).size).toBe(3);

    await syncGiveaway(api.client, db, row, clock);
    const ended = getGiveaway(db, '10', row.id) as Giveaway;
    expect(ended).toMatchObject({ status: 'ended', poolHash: poolFingerprint(pool) });

    // Days of chat later, the pool is the same.
    clock = endsAt + 5 * day;
    for (const userId of users) chat(userId, 200, endsAt + hour);
    expect(drawPool(db, ended, clock)).toEqual(pool);
    markAnnounced(db, ended, 1);
    const result = await rerollGiveaway(api.client, ended, { now: clock });
    if (!result.ok) throw new Error(result.reason);
    const rest = pool.filter((entry) => !result.replaced.includes(entry.userId));
    expect(getGiveaway(db, '10', row.id)?.poolHash).toBe(poolFingerprint(rest));
  });

  it('redraws an unclaimed prize from the same weights', async () => {
    let clock = endsAt;
    const api = fakeGiveawayDiscord(() => clock);
    const row = open({ claimWithinMs: hour });
    api.seed(row.messageId as string, '20');
    const users = ['101', '102', '103'];
    for (const [index, userId] of users.entries()) {
      enterGiveaway(db, row, userId, 1, openedAt + index, openedAt - (index * year) / 4);
    }
    api.join(...users);
    const pool = drawPool(db, row, endsAt);
    await syncGiveaway(api.client, db, row, clock);
    const [first] = giveawayWinners(db, '10', row.id);

    for (const userId of users) chat(userId, 30, endsAt + minute);
    clock = endsAt + 2 * hour;
    await syncGiveaway(api.client, db, row, clock);
    const rest = pool.filter((entry) => entry.userId !== first?.userId);
    expect(getGiveaway(db, '10', row.id)).toMatchObject({
      round: 2,
      poolHash: poolFingerprint(rest),
    });
  });

  it('closes the window when staff end it early', () => {
    const row = open();
    chat('a', 5, openedAt + hour);
    chat('a', 5, openedAt + 5 * hour);
    const ended = endGiveawayNow(db, row, openedAt + 2 * hour) as Giveaway;
    expect(memberLoyalty(db, ended, 'a', null, endsAt)?.during).toBe(60);
    expect(loyaltyWindow(ended, endsAt)).toEqual({
      openedAt,
      until: openedAt + 2 * hour,
      duringTarget: 5,
    });
  });
});

describe('buttons', () => {
  const press = (kind: 'e' | 'd', row: Giveaway, joinedAt: number) => ({
    customId: `gw:${kind}:${row.guildId}:${row.id}`,
    guildId: row.guildId,
    user: { id: '501' },
    member: {
      id: '501',
      guild: { id: row.guildId },
      roles: { cache: new Map() as never },
      joinedTimestamp: joinedAt,
      premiumSinceTimestamp: null,
      user: { id: '501', bot: false, createdTimestamp: 0 },
    },
    inCachedGuild: () => true,
    inRawGuild: () => false,
    reply: vi.fn(async (_body: unknown) => undefined),
  });

  it('shows the presser their bonus on entering and in Details, with odds that count it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(openedAt + 5 * hour);
    try {
      const guildId = '123456789012345678';
      const row = openGiveaway(
        db,
        guildId,
        '20',
        snowflakeAt(openedAt),
        'Nitro',
        '2',
        endsAt,
        openedAt,
        { durationMs: endsAt - openedAt, loyalty: true },
      );
      chat('501', 5, openedAt + hour, { guildId });
      for (let n = 0; n < 8; n++) enterGiveaway(db, row, `9${n}`, 1, openedAt, null);
      const { Collection } = await import('discord.js');
      const send = async (kind: 'e' | 'd') => {
        const input = press(kind, row, openedAt - 2 * year);
        input.member.roles.cache = new Collection() as never;
        await (kind === 'e' ? enterGiveawayButton : detailsButton)(input as never);
        return cardText(input.reply.mock.calls[0]?.[0] as never);
      };
      const line =
        'Loyalty bonus so far: **+1.10** entries (time in the server +0.80, messages +0.00, during this giveaway +0.30).';
      expect(await send('e')).toContain(line);
      expect(await send('e')).toContain(line);
      const details = await send('d');
      expect(details).toContain(line);
      expect(details).toContain('**Entries:** 10.1 ');
      expect(details).toContain('about 1 in 5.');
    } finally {
      vi.useRealTimers();
    }
  });
});
