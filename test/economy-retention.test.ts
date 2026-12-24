import { eq } from 'drizzle-orm';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { flips, type LedgerReason, ledger, rolls, spins } from '../src/db/schema.js';
import { yesterdayGambling } from '../src/features/economy/cashback.js';
import { retention } from '../src/features/economy/config.js';
import { coinHistory, getOrCreateWallet } from '../src/features/economy/index.js';
import { purgeWallet } from '../src/features/economy/prune.js';
import { pruneHistory } from '../src/features/economy/retention.js';
import { giveaway } from '../src/features/giveaways/config.js';
import { drawPool, memberLoyalty } from '../src/features/giveaways/loyalty.js';
import { enterGiveaway, getGiveaway } from '../src/features/giveaways/store.js';
import { testDatabase } from './support/db.js';
import { snowflakeAt } from './support/giveaway-discord.js';
import { openGiveaway } from './support/giveaways.js';

const day = 86_400_000;
const hour = 3_600_000;
const now = Date.UTC(2027, 5, 1);
const playCutoff = now - retention.playDays * day;
const ledgerCutoff = now - retention.ledgerDays * day;
const { messagesTarget } = giveaway.loyalty;

let db: Db;

beforeEach(() => {
  db = testDatabase();
});

function rows(userId: string, times: number[], reason: LedgerReason = 'chat', guildId = '10') {
  getOrCreateWallet(db, guildId, userId, now);
  db.delete(ledger).where(eq(ledger.reason, 'start')).run();
  const values = times.map((createdAt) => ({
    guildId,
    userId,
    delta: 5,
    balanceAfter: 5,
    reason,
    createdAt,
  }));
  for (let at = 0; at < values.length; at += 500) {
    db.insert(ledger)
      .values(values.slice(at, at + 500))
      .run();
  }
}

/** `count` times a minute apart from `from`. */
const times = (count: number, from: number) =>
  Array.from({ length: count }, (_, n) => from + n * 60_000);

/** One spin, flip and roll at each time. */
function plays(...at: number[]) {
  for (const createdAt of at) {
    const base = { guildId: '10', createdAt };
    db.insert(spins)
      .values({ ...base, userId: '1', mode: 'wager', reels: 'abc', result: 'none' })
      .run();
    db.insert(flips)
      .values({
        ...base,
        mode: 'bot',
        challengerId: '1',
        bet: 1,
        challengerSide: 'heads',
        resultSide: 'tails',
        rake: 1,
      })
      .run();
    db.insert(rolls)
      .values({
        ...base,
        userId: '1',
        bet: 1,
        call: 'high',
        die1: 1,
        die2: 1,
        won: 0,
        payout: 0,
        edge: 1,
      })
      .run();
  }
}

const playTimes = () =>
  [spins, flips, rolls].map((table) =>
    db
      .select({ at: table.createdAt })
      .from(table)
      .all()
      .map((row) => row.at),
  );
const ledgerRows = () => db.select().from(ledger).all();

describe('pruneHistory', () => {
  it('deletes only what is older than each period', async () => {
    plays(playCutoff - 1, playCutoff, now);
    rows('1', [ledgerCutoff - 1, ledgerCutoff, now], 'bet');
    rows('1', [ledgerCutoff - 1], 'chat');

    await pruneHistory(db, now);

    expect(playTimes()).toEqual(Array(3).fill([playCutoff, now]));
    // The one old chat row is among the newest the bonus counts, so it stays.
    expect(ledgerRows().map((row) => [row.reason, row.createdAt])).toEqual([
      ['bet', ledgerCutoff],
      ['bet', now],
      ['chat', ledgerCutoff - 1],
    ]);
  });

  it('keeps the newest old chat rows the bonus counts, per member', async () => {
    rows('1', times(messagesTarget + 30, ledgerCutoff - 100 * day));
    rows('1', times(3, ledgerCutoff));
    rows('2', times(5, ledgerCutoff - 100 * day));

    await pruneHistory(db, now);

    const of = (userId: string) =>
      ledgerRows()
        .filter((row) => row.userId === userId && row.reason === 'chat')
        .map((row) => row.createdAt);
    expect(of('1')).toEqual([
      ...times(messagesTarget + 30, ledgerCutoff - 100 * day).slice(30),
      ...times(3, ledgerCutoff),
    ]);
    expect(of('2')).toHaveLength(5);
  });

  it('works in batches, lets the event loop run and stops at the bound', async () => {
    plays(...times(25, 0));
    rows('1', times(25, 0), 'bet');
    let turns = 0;
    let running = true;
    const tick = () => {
      turns++;
      if (running) setImmediate(tick);
    };
    setImmediate(tick);
    const limits = { batch: 5, memberBatch: 1, maxRowsPerRun: 10 };

    expect(await pruneHistory(db, now, limits)).toBe(40);
    running = false;
    expect(turns).toBeGreaterThan(3);
    expect(playTimes().map((left) => left.length)).toEqual([15, 15, 15]);
    expect(ledgerRows().filter((row) => row.reason === 'bet')).toHaveLength(15);

    await pruneHistory(db, now, limits);
    await pruneHistory(db, now, limits);
    expect(playTimes()).toEqual([[], [], []]);
    expect(ledgerRows()).toEqual([]);
  });

  describe('work for wallets with nothing to delete', () => {
    /** The statements one run prepares, with how often each was. */
    async function statements() {
      const client = db.$client;
      const prepare = client.prepare.bind(client);
      const seen = new Map<string, number>();
      client.prepare = ((query: string) => {
        seen.set(query, (seen.get(query) ?? 0) + 1);
        return prepare(query);
      }) as typeof client.prepare;
      try {
        await pruneHistory(db, now);
      } finally {
        client.prepare = prepare;
      }
      return seen;
    }
    const onLedger = (seen: Map<string, number>) =>
      [...seen].filter(([query]) => /from "?ledger/.test(query));
    const recent = (members: number) => {
      for (let n = 0; n < members; n++) rows(`${1000 + n}`, [ledgerCutoff, now], 'bet');
    };

    it('reads one row and visits no wallet when the first ledger row is not old', async () => {
      recent(3 * retention.memberBatch);

      const seen = onLedger(await statements());

      expect(seen).toEqual([[expect.stringContaining('order by "ledger"."id" asc'), 1]]);
      expect(ledgerRows()).toHaveLength(6 * retention.memberBatch);
    });

    it('runs statements only for the wallets that have something old', async () => {
      // An old chat row the bonus counts stays for good, so the first row is always old.
      rows('1', [ledgerCutoff - 1], 'chat');
      rows('2', times(messagesTarget, ledgerCutoff - 100 * day));
      recent(3 * retention.memberBatch);
      rows('3', [ledgerCutoff - 1], 'bet');
      const kept = ledgerRows().length - 1;

      const seen = onLedger(await statements());

      const deletes = seen.filter(([query]) => query.startsWith('delete'));
      // The wallet with the old bet: one delete for its other rows, one for its chat rows.
      expect(deletes.map(([, runs]) => runs)).toEqual([1, 1]);
      const scans = seen.filter(([query]) => query.includes('from wallets w'));
      expect(scans).toEqual([[expect.any(String), 1]]);
      expect(ledgerRows()).toHaveLength(kept);
      expect(ledgerRows().some((row) => row.userId === '3')).toBe(false);
    });

    it('finds those wallets on indexes', async () => {
      rows('1', [ledgerCutoff - 1], 'chat');
      const [scan] = [...(await statements()).keys()].filter((query) =>
        query.includes('from wallets w'),
      );
      const plan = db.$client
        .prepare(`explain query plan ${scan}`)
        .all({ before: 1, kept: 1, last: 0, limit: 1 })
        .map((row) => (row as { detail: string }).detail);

      expect(plan.filter((step) => step.includes('ledger'))).toEqual([
        expect.stringContaining('ledger_user_time_idx (guild_id=? AND user_id=? AND created_at<?)'),
        expect.stringContaining('ledger_chat_idx (guild_id=? AND user_id=? AND created_at<?)'),
      ]);
      expect(plan.join()).not.toContain('SCAN l');
    });
  });

  it('leaves every loyalty result of a giveaway still in play exactly as it was', async () => {
    const age = fc.integer({ min: 0, max: 600 });
    // Bursts, so members land on both sides of the target.
    const burst = fc.record({ count: fc.integer({ min: 0, max: 700 }), daysAgo: age });
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(burst, { maxLength: 4 }), { minLength: 1, maxLength: 3 }),
        // A giveaway whose draw is long overdue opened before the retention cutoff.
        fc.array(fc.record({ daysAgo: age, hours: fc.integer({ min: 1, max: 720 }) }), {
          minLength: 1,
          maxLength: 3,
        }),
        async (members, giveaways) => {
          db = testDatabase();
          members.forEach((bursts, n) => {
            for (const { count, daysAgo } of bursts) {
              rows(`${n + 1}`, times(count, now - daysAgo * day));
            }
          });
          const open = giveaways.map(({ daysAgo, hours }, n) => {
            const openedAt = now - daysAgo * day;
            const row = openGiveaway(
              db,
              '10',
              '20',
              snowflakeAt(openedAt + n),
              'Nitro',
              '99',
              openedAt + hours * hour,
              openedAt,
              { durationMs: hours * hour, loyalty: true },
            );
            members.forEach((_, m) => {
              enterGiveaway(db, row, `${m + 1}`, 1, openedAt + n, openedAt);
            });
            return row;
          });
          const results = () =>
            open.map(({ guildId, id }) => {
              const row = getGiveaway(db, guildId, id);
              if (!row) throw new Error('giveaway gone');
              return {
                pool: drawPool(db, row, now),
                members: members.map((_, m) => memberLoyalty(db, row, `${m + 1}`, 0, now)),
              };
            });

          const before = results();
          await pruneHistory(db, now);
          expect(results()).toEqual(before);
        },
      ),
      { numRuns: 30 },
    );
  });

  it('plans every query on an index', () => {
    const plan = (query: string) =>
      db.$client
        .prepare(`explain query plan ${query}`)
        .all()
        .map((row) => (row as { detail: string }).detail)
        .join('\n');
    const logged: string[] = [];
    const client = db.$client;
    const prepare = client.prepare.bind(client);
    client.prepare = ((query: string) => {
      logged.push(query);
      return prepare(query);
    }) as typeof client.prepare;
    getOrCreateWallet(db, '10', '1', now);
    const planned = (run: () => unknown) => {
      logged.length = 0;
      run();
      return [...logged];
    };
    const queries = {
      cashback: planned(() => yesterdayGambling(db, '10', '1', now)),
      history: planned(() => coinHistory(db, '10', '1')),
      purge: planned(() => purgeWallet(db, '10', '1', now)).filter((query) =>
        query.startsWith('delete from "flips"'),
      ),
    };
    client.prepare = prepare;
    const explain = (query: string) => plan(query.replaceAll('?', "'1'"));

    expect(queries.cashback.map(explain)).toEqual([
      expect.stringContaining(
        'ledger_user_time_idx (guild_id=? AND user_id=? AND created_at>? AND created_at<?)',
      ),
    ]);
    const history = queries.history.map(explain).join();
    expect(history).toContain('ledger_user_idx');
    expect(history).not.toContain('TEMP B-TREE');
    expect(queries.purge.map(explain)).toEqual([
      expect.stringContaining('flips_challenger_idx'),
      expect.stringContaining('flips_opponent_idx'),
    ]);
    // What loyalty counts, and what retention deletes of it.
    expect(
      plan(
        "select 1 from ledger where guild_id = '1' and user_id = '1' and reason = 'chat' and created_at >= 0 and created_at <= 1",
      ),
    ).toContain('ledger_chat_idx');
    expect(
      plan(
        "select id from ledger where guild_id = '1' and user_id = '1' and reason = 'chat' and created_at < 1 order by created_at desc limit 500 offset 1000",
      ),
    ).toContain('ledger_chat_idx');
  });
});
