import { and, eq, exists, ne, notInArray, or, type SQL, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { giveawayEntries, giveaways } from '../../db/schema.js';
import { giveaway } from './config.js';
import type { PoolEntry } from './draw.js';
import {
  type Entrant,
  entrantPool,
  entryTotals,
  type Giveaway,
  giveawayOpenedAt,
} from './store.js';

/**
 * The loyalty bonus of a classic giveaway (`row.loyalty`): time in the server, messages sent over
 * time and messages during the giveaway each add a capped share of an entry, on top of the entries
 * everyone has. It is never stored: it is worked out from the join date saved with the entry and
 * the rewarded chat messages in the ledger (at most one a minute, no commands), up to the
 * giveaway's end, so a reroll weighs everyone exactly as the draw did.
 */

const { loyalty } = giveaway;
const hour = 3_600_000;

/** What a member's bonus is made of, in hundredths of an entry. */
export interface LoyaltyBonus {
  tenure: number;
  messages: number;
  during: number;
  total: number;
}

export interface LoyaltyFacts {
  joinedAt: number | null;
  /** Counted messages up to the end of the window, however long ago. */
  messages: number;
  /** Counted messages since the giveaway opened. */
  during: number;
}

/** The time a giveaway's bonus is read over. */
export interface LoyaltyWindow {
  openedAt: number;
  /** The end, or now while it runs. */
  until: number;
  /** Messages since `openedAt` that earn the whole share: more for a longer giveaway. */
  duringTarget: number;
}

export function loyaltyWindow(
  row: Pick<Giveaway, 'messageId' | 'endsAt' | 'durationMs'>,
  now: number,
): LoyaltyWindow {
  const endsAt = row.endsAt ?? now;
  const openedAt = giveawayOpenedAt(row) ?? endsAt;
  const hours = Math.round((endsAt - openedAt) / hour);
  return {
    openedAt,
    until: Math.min(endsAt, now),
    duringTarget: Math.min(
      Math.max(hours * loyalty.duringPerHour, loyalty.minDuringTarget),
      loyalty.maxDuringTarget,
    ),
  };
}

/**
 * When the oldest loyalty giveaway of a server that can still draw or reroll opened (Infinity when
 * none can): history pruning keeps every `chat` row since then, and each member's newest
 * `messagesTarget` before it, which leaves every bonus exactly as it was. An ended giveaway whose
 * entries are pruned has nobody left to draw.
 */
export function oldestLoyaltyOpening(db: DbOrTx, guildId: string): number {
  const entries = db
    .select({ one: sql`1` })
    .from(giveawayEntries)
    .where(
      and(
        eq(giveawayEntries.guildId, giveaways.guildId),
        eq(giveawayEntries.giveawayId, giveaways.id),
      ),
    );
  const rows = db
    .select()
    .from(giveaways)
    .where(
      and(
        eq(giveaways.guildId, guildId),
        eq(giveaways.loyalty, true),
        notInArray(giveaways.status, ['cancelled', 'deleted']),
        or(ne(giveaways.status, 'ended'), exists(entries)),
      ),
    )
    .all();
  return Math.min(...rows.map((row) => giveawayOpenedAt(row) ?? row.endsAt ?? Infinity));
}

/** `points` in proportion to how far `value` is towards `target`, never below 0 or above `points`. */
const share = (points: number, value: number, target: number) =>
  Math.floor(points * Math.min(Math.max(value / target, 0), 1));

export function loyaltyBonus(facts: LoyaltyFacts, window: LoyaltyWindow): LoyaltyBonus {
  const { points } = loyalty;
  const stayed = facts.joinedAt === null ? 0 : window.until - facts.joinedAt;
  const tenure = share(points.tenure, stayed, loyalty.tenureTargetMs);
  const messages = share(points.messages, facts.messages, loyalty.messagesTarget);
  const during = share(points.during, facts.during, window.duringTarget);
  return { tenure, messages, during, total: tenure + messages + during };
}

/**
 * Counts a member's rewarded chat messages from `after` to `until`, reading no more than `limit`
 * rows. `reason` stays a literal: a bound value would not use the partial index `ledger_chat_idx`.
 */
const chatCount = (guildId: SQL, userId: SQL, after: number, until: number, limit: number) =>
  sql<number>`(select count(*) from (select 1 from ledger as chat where chat.guild_id = ${guildId} and chat.user_id = ${userId} and chat.reason = 'chat' and chat.created_at >= ${after} and chat.created_at <= ${until} limit ${limit}))`;

const chatCounts = (guildId: SQL, userId: SQL, window: LoyaltyWindow) => ({
  messages: chatCount(guildId, userId, 0, window.until, loyalty.messagesTarget),
  during: chatCount(guildId, userId, window.openedAt, window.until, window.duringTarget),
});

/** The bonus of a member who joined the server at `joinedAt`, or null when the giveaway has none. */
export function memberLoyalty(
  db: DbOrTx,
  row: Giveaway,
  userId: string,
  joinedAt: number | null,
  now: number,
): LoyaltyBonus | null {
  if (!row.loyalty) return null;
  const window = loyaltyWindow(row, now);
  const { messages, during } = chatCounts(sql`${row.guildId}`, sql`${userId}`, window);
  const counts = db.get<{ messages: number; during: number }>(
    sql`select ${messages} as messages, ${during} as during`,
  );
  return loyaltyBonus({ joinedAt, ...counts }, window);
}

/** Every entrant's bonus in hundredths of an entry, by user. */
function entrantBonuses(db: DbOrTx, row: Giveaway, now: number): Map<string, number> {
  const window = loyaltyWindow(row, now);
  const { messages, during } = chatCounts(sql`entry.guild_id`, sql`entry.user_id`, window);
  const rows = db.all<LoyaltyFacts & { userId: string }>(
    sql`select entry.user_id as userId, entry.joined_at as joinedAt, ${messages} as messages, ${during} as during from giveaway_entries as entry where entry.guild_id = ${row.guildId} and entry.giveaway_id = ${row.id} and entry.removed_at is null`,
  );
  return new Map(rows.map((facts) => [facts.userId, loyaltyBonus(facts, window).total]));
}

/**
 * The pool a draw, reroll or claim redraw picks from: `entrantPool`, and with the loyalty bonus
 * every weight in hundredths of an entry, the bonus added.
 */
export function drawPool(
  db: DbOrTx,
  row: Giveaway,
  now: number,
  exclude?: ReadonlySet<string>,
): PoolEntry[] {
  const pool = entrantPool(db, row, exclude);
  if (!row.loyalty) return pool;
  const bonuses = entrantBonuses(db, row, now);
  return pool.map(({ userId, weight }) => ({
    userId,
    weight: weight * loyalty.unit + (bonuses.get(userId) ?? 0),
  }));
}

/** The last bonus sum of each large giveaway, by `guild:id`; an expired one goes at the next sum. */
const bonusSums = new Map<string, { sum: number; expiresAt: number }>();

/**
 * Every entrant's bonus added up. Members can ask for it as often as they press Details and it
 * reads every entrant's messages, so a large giveaway's is kept for `totalsCacheMs`.
 */
function bonusSum(db: DbOrTx, row: Giveaway, entrants: number, now: number): number {
  const key = `${row.guildId}:${row.id}`;
  const large = entrants >= loyalty.totalsCacheEntrants;
  const cached = large ? bonusSums.get(key) : undefined;
  if (cached !== undefined && now < cached.expiresAt) return cached.sum;
  let sum = 0;
  for (const bonus of entrantBonuses(db, row, now).values()) sum += bonus;
  if (large) {
    for (const [other, { expiresAt }] of bonusSums) if (expiresAt <= now) bonusSums.delete(other);
    bonusSums.set(key, { sum, expiresAt: now + loyalty.totalsCacheMs });
  }
  return sum;
}

/** Entrants and their entries in all, loyalty bonuses included: what odds are read against. */
export function drawTotals(
  db: DbOrTx,
  row: Giveaway,
  now: number,
): { entrants: number; entries: number } {
  const { entrants, entries } = entryTotals(db, row);
  if (!row.loyalty) return { entrants, entries };
  const total = entries * loyalty.unit + bonusSum(db, row, entrants, now);
  return { entrants, entries: total / loyalty.unit };
}

/** A page of entrants with each one's bonus, when the giveaway has the loyalty bonus. */
export function withLoyalty(
  db: DbOrTx,
  row: Giveaway,
  entrants: readonly Entrant[],
  now: number,
): (Entrant & { loyalty?: number })[] {
  if (!row.loyalty) return [...entrants];
  return entrants.map((entrant) => ({
    ...entrant,
    loyalty: memberLoyalty(db, row, entrant.userId, entrant.joinedAt, now)?.total ?? 0,
  }));
}
