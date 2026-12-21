import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { ledger, wallets } from '../src/db/schema.js';
import {
  cashbackFor,
  coinHistory,
  coinHistoryCard,
  credit,
  creditGiveawayPrize,
  dayMs,
  debit,
  findWallet,
  gamblingReasons,
  getOrCreateWallet,
  startingBalance,
} from '../src/features/economy/index.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { expectLedgerConsistent } from './support/ledger.js';

let db: Db;
const prize = { guildId: 'g', userId: '1', amount: 500, giveawayId: 7, now: 5 };

beforeEach(() => {
  db = testDatabase();
});

describe('creditGiveawayPrize', () => {
  it('opens a missing wallet and credits the prize, pointing at the giveaway', () => {
    expect(creditGiveawayPrize(db, prize)).toBe(startingBalance + 500);
    expect(
      db
        .select()
        .from(ledger)
        .all()
        .map(({ reason, delta, ref }) => ({ reason, delta, ref })),
    ).toEqual([
      { reason: 'start', delta: startingBalance, ref: null },
      { reason: 'giveaway', delta: 500, ref: 7 },
    ]);
    expectLedgerConsistent(db);
  });

  it('credits an existing wallet and leaves its cooldowns alone', () => {
    getOrCreateWallet(db, 'g', '1', 1);
    db.update(wallets).set({ lastDailyAt: 2, lastCollectAt: 3, dailyStreak: 4 }).run();
    const before = findWallet(db, 'g', '1');
    expect(creditGiveawayPrize(db, prize)).toBe(startingBalance + 500);
    expect(findWallet(db, 'g', '1')).toEqual({ ...before, balance: startingBalance + 500 });
  });

  it('commits and rolls back with the transaction it runs in', () => {
    db.transaction((tx) => {
      creditGiveawayPrize(tx, prize);
      creditGiveawayPrize(tx, { ...prize, userId: '2' });
    });
    expect(db.select().from(wallets).all()).toHaveLength(2);
    expect(() =>
      db.transaction((tx) => {
        creditGiveawayPrize(tx, { ...prize, userId: '3' });
        throw new Error('the draw failed');
      }),
    ).toThrow('the draw failed');
    expect(findWallet(db, 'g', '3')).toBeUndefined();
    expect(
      db
        .select()
        .from(ledger)
        .all()
        .filter((row) => row.userId === '3'),
    ).toEqual([]);
    expectLedgerConsistent(db);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2])(
    'refuses %s coins and writes nothing',
    (amount) => {
      expect(() => creditGiveawayPrize(db, { ...prize, amount })).toThrow(RangeError);
      expect(db.select().from(wallets).all()).toEqual([]);
      expect(db.select().from(ledger).all()).toEqual([]);
    },
  );

  it('is not gambling income: no cashback on a day that lost a bet but won a prize', () => {
    const day = 100 * dayMs;
    getOrCreateWallet(db, 'g', '1', day);
    debit(db, { guildId: 'g', userId: '1', amount: 1_000, reason: 'bet', now: day + 1 });
    creditGiveawayPrize(db, { ...prize, amount: 5_000, now: day + 2 });
    const owed = cashbackFor(db, 'g', '1', day + dayMs);
    expect(owed).toBeGreaterThan(0);
    // The same day without the prize owes the same cashback.
    getOrCreateWallet(db, 'g', '2', day);
    debit(db, { guildId: 'g', userId: '2', amount: 1_000, reason: 'bet', now: day + 1 });
    expect(cashbackFor(db, 'g', '2', day + dayMs)).toBe(owed);
    expect(gamblingReasons as readonly string[]).not.toContain('giveaway');
  });

  it('reads as a giveaway prize in /coins history', () => {
    creditGiveawayPrize(db, prize);
    credit(db, { guildId: 'g', userId: '1', amount: 1, reason: 'admin_grant', now: 6 });
    expect(cardText({ components: [coinHistoryCard(coinHistory(db, 'g', '1'))] })).toContain(
      '**+500** coins · Giveaway prize',
    );
  });
});
