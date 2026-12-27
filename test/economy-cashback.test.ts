import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import type { LedgerReason } from '../src/db/schema.js';
import { coinflip } from '../src/features/coinflip/config.js';
import { dice } from '../src/features/dice/config.js';
import { cashback } from '../src/features/economy/config.js';
import {
  cashbackFor,
  cashbackOf,
  claimDaily,
  credit,
  dailyCard,
  debit,
  getOrCreateWallet,
} from '../src/features/economy/index.js';
import {
  wager as gambaWager,
  type PayoutTier,
  payoutBps,
  pot,
} from '../src/features/gamba/config.js';
import { evaluate } from '../src/features/gamba/evaluate.js';
import { spinGamba } from '../src/features/gamba/index.js';
import { maxPotWin, potContribution, potShare, rareWinShare } from '../src/features/gamba/pot.js';
import { testDatabase } from './support/db.js';
import { expectLedgerConsistent } from './support/ledger.js';

const DAY = 86_400_000;
const g = 'g';
const u = '1';
let db: Db;

beforeEach(() => {
  db = testDatabase();
  getOrCreateWallet(db, g, u, 0);
  credit(db, { guildId: g, userId: u, amount: 100_000, reason: 'admin_grant', now: 0 });
});

const move = (reason: LedgerReason, delta: number, now: number) =>
  delta < 0
    ? debit(db, { guildId: g, userId: u, amount: -delta, reason, now })
    : credit(db, { guildId: g, userId: u, amount: delta, reason, now });

describe('cashbackFor', () => {
  it("pays 10% of yesterday's net loss across spins and flips", () => {
    move('bet', -5_000, 99 * DAY + 10);
    move('payout', 4_800, 99 * DAY + 10);
    move('flip_bet', -3_000, 99 * DAY + 20);
    move('flip_win', 2_700, 99 * DAY + 20);
    // Lost 500 of 8,000 staked: 10% is 50, but 0.5% of the stakes is 40.
    expect(cashbackFor(db, g, u, 100 * DAY + 5)).toBe(40);
  });

  it('pays 10% of the loss when that is the smaller cap', () => {
    for (let i = 0; i < 10; i++) {
      move('bet', -1_000, 99 * DAY + i);
      move('payout', 980, 99 * DAY + i);
    }
    // Lost 200 of 10,000: 10% is 20, the stake cap 50.
    expect(cashbackFor(db, g, u, 100 * DAY + 5)).toBe(20);
  });

  it("dice losses count toward yesterday's net and stakes", () => {
    move('dice_bet', -1_000, 99 * DAY + 10);
    move('dice_win', 237, 99 * DAY + 10);
    move('dice_bet', -100, 99 * DAY + 20);
    // Lost 863 of 1,100 staked: 0.5% of the stakes is 5.
    expect(cashbackFor(db, g, u, 100 * DAY + 5)).toBe(5);
  });

  it('pays nothing after a winning or even day', () => {
    move('bet', -100, 99 * DAY);
    move('payout', 200, 99 * DAY);
    expect(cashbackFor(db, g, u, 100 * DAY)).toBe(0);
    expect(cashbackFor(db, g, u, 101 * DAY)).toBe(0);
  });

  it('counts only the previous UTC day', () => {
    move('bet', -1_000, 98 * DAY + DAY - 1);
    move('bet', -1_000, 100 * DAY);
    move('bet', -2_000, 99 * DAY);
    move('bet', -2_000, 100 * DAY - 1);
    expect(cashbackFor(db, g, u, 100 * DAY + 1)).toBe(20);
  });

  it('ignores income that is not gambling', () => {
    move('bet', -10_000, 99 * DAY);
    move('daily', 500, 99 * DAY);
    move('admin_grant', 500, 99 * DAY);
    expect(cashbackFor(db, g, u, 100 * DAY)).toBe(50);
  });

  it('caps one big losing bet at 0.5% of it, not 10%', () => {
    move('bet', -10_000, 99 * DAY);
    expect(cashbackFor(db, g, u, 100 * DAY)).toBe(50);
  });

  it('caps at 1,000', () => {
    credit(db, { guildId: g, userId: u, amount: 1_000_000, reason: 'admin_grant', now: 0 });
    for (let i = 0; i < 30; i++) {
      move('bet', -10_000, 99 * DAY + i);
      move('payout', 9_000, 99 * DAY + i);
    }
    // Lost 30,000 of 300,000: 10% is 3,000 and the stake cap 1,500.
    expect(cashbackFor(db, g, u, 100 * DAY)).toBe(1_000);
  });

  it('looks only at this user in this guild', () => {
    getOrCreateWallet(db, g, '2', 0);
    debit(db, { guildId: g, userId: '2', amount: 500, reason: 'bet', now: 99 * DAY });
    expect(cashbackFor(db, g, u, 100 * DAY)).toBe(0);
    expect(cashbackFor(db, g, '2', 100 * DAY)).toBe(2);
  });
});

describe('claimDaily with cashback', () => {
  it('credits the cashback as its own ledger row and shows it on the card', () => {
    move('bet', -40_000, 99 * DAY);
    const result = claimDaily(db, g, u, 100 * DAY);
    expect(result).toMatchObject({ amount: 475, cashback: 200, balance: 101_000 - 40_000 + 675 });
    const rows = db.$client
      .prepare("select reason, delta from ledger where reason in ('daily', 'cashback') order by id")
      .all();
    expect(rows).toEqual([
      { reason: 'daily', delta: 475 },
      { reason: 'cashback', delta: 200 },
    ]);
    expect(JSON.stringify(dailyCard(result, u).toJSON())).toContain(
      "+200 cashback on yesterday's losses",
    );
    expectLedgerConsistent(db);
  });

  it('writes no cashback row and no card line after a winning day', () => {
    const result = claimDaily(db, g, u, 100 * DAY);
    expect(result.cashback).toBe(0);
    expect(
      db.$client.prepare("select count(*) from ledger where reason = 'cashback'").pluck().get(),
    ).toBe(0);
    expect(JSON.stringify(dailyCard(result, u).toJSON())).not.toContain('cashback');
  });
});

describe('cashback against the house edge', () => {
  const share = cashback.stakeShareBps / 10_000;

  it('never pays more than 0.5% of the stakes, whatever the loss', async () => {
    await fc.assert(
      fc.property(fc.nat(10_000_000), fc.nat(10_000_000), (staked, lost) => {
        expect(cashbackOf({ net: -lost, staked })).toBeLessThanOrEqual(staked * share);
      }),
    );
  });

  // Since cashback is at most `share` of the stakes, any game whose edge on every bet is above it
  // stays a losing proposition with cashback, whatever the bet sizes or count.
  it('stays below the dice edge and the coinflip rake', () => {
    expect(share).toBeLessThan(dice.edgePercent / 100);
    expect(share).toBeLessThan(coinflip.rakePercent / 100);
  });

  it('stays below the gamba edge at every bet while the pot is at its seed', () => {
    const tierCounts: Partial<Record<PayoutTier, number>> = {};
    for (let a = 0; a < 21; a++) {
      for (let b = 0; b < 21; b++) {
        for (let c = 0; c < 21; c++) {
          const draws = [a, b, c];
          const { tier } = evaluate(spinGamba(() => draws.shift() ?? 0));
          tierCounts[tier] = (tierCounts[tier] ?? 0) + 1;
        }
      }
    }
    for (let bet = gambaWager.minBet; bet <= gambaWager.maxBet; bet++) {
      const amount = pot.seed + potContribution(bet);
      let total = 0;
      for (const [tier, count] of Object.entries(tierCounts) as [PayoutTier, number][]) {
        const potWon =
          tier === 'cppTriple'
            ? Math.min(potShare(amount, bet), maxPotWin(bet, tier))
            : rareWinShare(amount, bet, tier);
        total += count * (Math.floor((bet * payoutBps[tier]) / 10_000) + potWon);
      }
      const edge = 1 - total / 21 ** 3 / bet;
      expect(edge, `bet ${bet}`).toBeGreaterThan(share);
    }
    // A pot large enough for the per-bet caps to bind (about 96x the bet) can bring the gamba
    // edge near 0.05%, where a day of a few large losing spins can still come out slightly ahead
    // (at most about 0.3% of the stakes, measured when this cap was chosen).
  });
});
