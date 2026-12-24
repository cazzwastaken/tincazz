import { container } from '@sapphire/framework';
import { and, asc, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { flips, ledger, rolls, spins } from '../../db/schema.js';
import { giveaway } from '../giveaways/config.js';
import { oldestLoyaltyOpening } from '../giveaways/loyalty.js';
import type { Job } from '../scheduler/index.js';
import { retention } from './config.js';
import { dayMs } from './time.js';

type Limits = Record<'batch' | 'memberBatch' | 'maxRowsPerRun', number>;

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Deletes the rows of a play table older than `before`, oldest first. Ids are handed out in time
 * order, so it only reads the front of the table and needs no index on the time.
 */
async function prunePlays(
  db: Db,
  table: typeof spins | typeof flips | typeof rolls,
  before: number,
  { batch, maxRowsPerRun }: Limits,
): Promise<number> {
  let removed = 0;
  while (removed < maxRowsPerRun) {
    const oldest = db.select({ id: table.id }).from(table).orderBy(asc(table.id)).limit(batch);
    const { changes } = db
      .delete(table)
      .where(and(inArray(table.id, oldest), lt(table.createdAt, before)))
      .run();
    removed += changes;
    if (changes < batch) break;
    await yieldToEventLoop();
  }
  return removed;
}

/**
 * The next `memberBatch` wallets by rowid, each with whether its ledger may hold rows to delete: a
 * row other than `chat` older than `before`, or more old `chat` rows than the bonus counts. One
 * statement of index lookups, so the wallets with nothing old cost no statement of their own.
 */
const walletsToPrune = `
  select w.rowid as rowid, w.guild_id as guildId, w.user_id as userId,
    exists (
      select 1 from ledger l
      where l.guild_id = w.guild_id and l.user_id = w.user_id
        and l.created_at < @before and l.reason <> 'chat'
    ) or exists (
      select 1 from ledger l
      where l.guild_id = w.guild_id and l.user_id = w.user_id
        and l.reason = 'chat' and l.created_at < @before
      order by l.created_at desc limit 1 offset @kept
    ) as old
  from wallets w where w.rowid > @last order by w.rowid limit @limit`;

interface WalletToPrune {
  rowid: number;
  guildId: string;
  userId: string;
  old: number;
}

/**
 * Deletes ledger rows older than `before`, wallet by wallet. A member's `chat` rows are the
 * giveaway loyalty bonus's message count: of those before both `before` and every giveaway still
 * in play, the newest `messagesTarget` stay, so no bonus changes. A run cut short by the bound
 * starts over next time. Ids are handed out in time order, so nothing is old while the first row
 * is not; after that only the wallets `walletsToPrune` flags are worked on.
 */
async function pruneLedger(
  db: Db,
  before: number,
  { batch, memberBatch, maxRowsPerRun }: Limits,
): Promise<number> {
  const first = db
    .select({ createdAt: ledger.createdAt })
    .from(ledger)
    .orderBy(asc(ledger.id))
    .limit(1)
    .get();
  if (!first || first.createdAt >= before) return 0;
  const candidates = db.$client.prepare<
    { before: number; kept: number; last: number; limit: number },
    WalletToPrune
  >(walletsToPrune);
  const chatBefore = new Map<string, number>();
  let removed = 0;
  let last = 0;
  for (;;) {
    const members = candidates.all({
      before,
      kept: giveaway.loyalty.messagesTarget,
      last,
      limit: memberBatch,
    });
    for (const { rowid, guildId, userId, old } of members) {
      last = rowid;
      if (!old) continue;
      const member = and(eq(ledger.guildId, guildId), eq(ledger.userId, userId));
      for (;;) {
        const others = db
          .select({ id: ledger.id })
          .from(ledger)
          .where(and(member, lt(ledger.createdAt, before), ne(ledger.reason, 'chat')))
          .limit(batch);
        const deleted = db.delete(ledger).where(inArray(ledger.id, others)).run().changes;
        removed += deleted;
        if (removed >= maxRowsPerRun) return removed;
        if (deleted < batch) break;
        await yieldToEventLoop();
      }
      for (;;) {
        // Read in the same tick as the delete, so a giveaway cannot move in between.
        let cutoff = chatBefore.get(guildId);
        if (cutoff === undefined) {
          cutoff = Math.min(before, oldestLoyaltyOpening(db, guildId));
          chatBefore.set(guildId, cutoff);
        }
        // A literal 'chat', so the partial index `ledger_chat_idx` serves it.
        const surplus = db
          .select({ id: ledger.id })
          .from(ledger)
          .where(and(member, sql`${ledger.reason} = 'chat'`, lt(ledger.createdAt, cutoff)))
          .orderBy(desc(ledger.createdAt))
          .limit(batch)
          .offset(giveaway.loyalty.messagesTarget);
        const deleted = db.delete(ledger).where(inArray(ledger.id, surplus)).run().changes;
        removed += deleted;
        if (removed >= maxRowsPerRun) return removed;
        if (deleted < batch) break;
        await yieldToEventLoop();
      }
    }
    if (members.length < memberBatch) return removed;
    await yieldToEventLoop();
  }
}

/** Deletes history past its `retention`; returns the rows deleted. */
export async function pruneHistory(db: Db, now: number, limits: Limits = retention) {
  let removed = 0;
  for (const table of [spins, flips, rolls]) {
    removed += await prunePlays(db, table, now - retention.playDays * dayMs, limits);
  }
  return removed + (await pruneLedger(db, now - retention.ledgerDays * dayMs, limits));
}

/** Daily: `pruneHistory`. */
export function createHistoryPruneJob(): Job {
  return {
    name: 'history-prune',
    everyMs: dayMs,
    async run(_client, now): Promise<boolean> {
      const removed = await pruneHistory(container.db, now);
      if (removed > 0) container.logger.debug(`economy: pruned ${removed} old history rows`);
      return true;
    },
  };
}
