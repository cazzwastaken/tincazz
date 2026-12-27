import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { flips, ledger, playerStats, pots, rolls, spins, wallets } from '../src/db/schema.js';
import { startingBalance } from '../src/features/economy/config.js';
import { purgeWallet } from '../src/features/economy/prune.js';
import { getOrCreateWallet } from '../src/features/economy/wallets.js';
import { testDatabase } from './support/db.js';
import { expectLedgerConsistent } from './support/ledger.js';

let db: Db;

beforeEach(() => {
  db = testDatabase();
});

function seed(userId: string, guildId = '2') {
  getOrCreateWallet(db, guildId, userId, 0);
  db.insert(playerStats).values({ guildId, userId, spins: 3 }).run();
  db.insert(spins)
    .values({ guildId, userId, mode: 'free', reels: 'abc', result: 'none', createdAt: 1 })
    .run();
  db.insert(rolls)
    .values({
      guildId,
      userId,
      bet: 1,
      call: 'high',
      die1: 1,
      die2: 2,
      won: 0,
      payout: 0,
      edge: 0,
      createdAt: 1,
    })
    .run();
}

const flip = (guildId: string, challengerId: string, opponentId: string | null) =>
  db
    .insert(flips)
    .values({
      guildId,
      mode: opponentId ? 'challenge' : 'bot',
      challengerId,
      opponentId,
      bet: 1,
      challengerSide: 'heads',
      resultSide: 'heads',
      winnerId: challengerId,
      rake: 0,
      createdAt: 1,
    })
    .run();

it('returns the balance and deletes everything stored about the member in that server', () => {
  seed('1');
  seed('9');
  seed('1', '3');
  flip('2', '1', null);
  flip('2', '9', '1');
  flip('2', '9', null);
  db.insert(pots).values({ guildId: '2', amount: 5, lastWinnerId: '1', lastWonAt: 7 }).run();

  expect(purgeWallet(db, '2', '1', 50)).toBe(startingBalance);

  const keys = (rows: { guildId: string; userId: string }[]) =>
    rows.map((r) => `${r.guildId}:${r.userId}`);
  for (const rows of [
    db.select().from(ledger).all(),
    db.select().from(spins).all(),
    db.select().from(rolls).all(),
    db.select().from(playerStats).all(),
    db.select().from(wallets).all(),
  ]) {
    expect(keys(rows)).not.toContain('2:1');
    expect(keys(rows)).toContain('2:9');
    expect(keys(rows)).toContain('3:1');
  }
  // Another server's rows for the same user, and other members', stay.
  expect(db.select().from(wallets).all()).toHaveLength(2);
  expect(db.select().from(flips).all()).toHaveLength(1);
  expect(db.select().from(pots).get()).toMatchObject({ lastWinnerId: null, lastWonAt: null });
  expectLedgerConsistent(db);
});

it('returns 0 without a wallet and keeps a pot another member won', () => {
  db.insert(pots).values({ guildId: '2', amount: 5, lastWinnerId: '9', lastWonAt: 7 }).run();
  expect(purgeWallet(db, '2', '9', 5)).toBe(0);
  expect(db.select().from(pots).get()?.lastWinnerId).toBe('9');
});
