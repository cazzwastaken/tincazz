import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { Db, DbOrTx, Tx } from '../../db/index.js';
import {
  type GiveawayKind,
  type GiveawayRoleKind,
  type GiveawayStatus,
  type GiveawayWinnerState,
  giveawayEntries,
  giveawayRoles,
  giveaways,
  giveawayWinners as winnerTable,
} from '../../db/schema.js';
import { creditGiveawayPrize } from '../economy/giveaway.js';
import { giveaway } from './config.js';

export type Giveaway = typeof giveaways.$inferSelect;
export type GiveawayWinner = typeof winnerTable.$inferSelect;
export type { GiveawayKind, GiveawayStatus, GiveawayWinnerState };

/** What identifies a giveaway: the store only reads these two fields of a row it is given. */
export type GiveawayKey = Pick<Giveaway, 'guildId' | 'id'>;

export interface GiveawayRoleRules {
  requiredRoleIds: string[];
  blockedRoleIds: string[];
  bypassRoleIds: string[];
  bonus: { roleId: string; bonus: number }[];
}

/** A giveaway to queue; everything after the first six defaults to a plain 1-winner classic one. */
export interface NewGiveaway {
  creationId: string;
  guildId: string;
  channelId: string;
  hostId: string;
  prize: string;
  durationMs: number;
  description?: string | null;
  kind?: GiveawayKind;
  winnerCount?: number;
  sponsorId?: string | null;
  /** A start after `now` queues the giveaway as `scheduled`; otherwise it posts right away. */
  startsAt?: number | null;
  pingRoleId?: string | null;
  winnerRoleId?: string | null;
  coinPrize?: number | null;
  minAccountAgeMs?: number | null;
  minMemberAgeMs?: number | null;
  boostersOnly?: boolean;
  requireAllRoles?: boolean;
  loyalty?: boolean;
  claimWithinMs?: number | null;
  repeatEveryMs?: number | null;
  roles?: Partial<GiveawayRoleRules>;
}

export type EnterOutcome =
  | { kind: 'entered'; entries: number; ended: boolean }
  | { kind: 'already'; entries: number }
  /** Staff removed them from this giveaway: they cannot enter it again. */
  | { kind: 'removed' }
  | { kind: 'closed' }
  | { kind: 'full' };

export type RemoveOutcome = 'removed' | 'barred' | 'already' | 'closed';

export type ClaimOutcome = 'claimed' | 'already' | 'not-winner' | 'expired' | 'closed';

export interface Entrant {
  userId: string;
  entries: number;
  enteredAt: number;
  joinedAt: number | null;
}

export interface PoolEntry {
  userId: string;
  weight: number;
}

/** The outcome of a draw: who won, out of how many entrants, and the pool's fingerprint. */
export interface DrawResult {
  winners: string[];
  entryCount: number;
  poolHash: string | null;
}

/** `replaced` are current winners to retire; `winners` are the new ones, never drawn before. */
export interface Redraw {
  replaced: string[];
  winners: string[];
  poolHash: string | null;
}

export type GiveawayChanges = Partial<Omit<Giveaway, 'guildId' | 'id'>>;

export interface GiveawayEdit {
  prize?: string;
  description?: string | null;
  winnerCount?: number;
  /** The new end; for a scheduled giveaway, `endsAt - now` becomes its duration once it starts. */
  endsAt?: number;
  repeatEveryMs?: number | null;
}

const liveStatuses: GiveawayStatus[] = ['scheduled', 'publishing', 'open'];
const finishedStatuses: GiveawayStatus[] = ['ended', 'cancelled', 'deleted'];
const insertChunk = 500;

function identity(row: GiveawayKey) {
  return and(eq(giveaways.guildId, row.guildId), eq(giveaways.id, row.id));
}

/** The giveaway's counted entries: a staff removal's tombstone is never counted, listed or drawn. */
function entriesOf(row: GiveawayKey) {
  return and(
    eq(giveawayEntries.guildId, row.guildId),
    eq(giveawayEntries.giveawayId, row.id),
    isNull(giveawayEntries.removedAt),
  );
}

/** The user's entry row, tombstone included. */
function entryKey(row: GiveawayKey, userId: string) {
  return and(
    eq(giveawayEntries.guildId, row.guildId),
    eq(giveawayEntries.giveawayId, row.id),
    eq(giveawayEntries.userId, userId),
  );
}

function winnersOf(row: GiveawayKey) {
  return and(eq(winnerTable.guildId, row.guildId), eq(winnerTable.giveawayId, row.id));
}

/** Entry order: first come first, ties broken by insertion. */
const entryOrder = [asc(giveawayEntries.enteredAt), asc(sql`rowid`)];
/** Draw order: by round, then in the order each round picked them. */
const winnerOrder = [asc(winnerTable.round), asc(winnerTable.drawnAt), asc(sql`rowid`)];

// --- Snowflakes -----------------------------------------------------------------------------

const discordEpoch = 1_420_070_400_000n;
const lowBitMask = 0x3f_ffff;

/** The creation time of a Discord snowflake, or null for anything that is not one. */
export function snowflakeTime(id: string | null): number | null {
  if (id === null || !/^\d{17,20}$/.test(id)) return null;
  return Number((BigInt(id) >> 22n) + discordEpoch);
}

/**
 * A snowflake created at `now`: the start of the history scan that recovers the giveaway's post.
 * The low bits come from the giveaway, and `attempt` moves past a taken one.
 */
export function newCreationId(now: number, guildId: string, id: number, attempt = 0): string {
  const time = BigInt(Math.trunc(now)) - discordEpoch;
  const base = (time > 0n ? time : 0n) << 22n;
  return (base + BigInt(lowBits(`${guildId}:${id}`) + attempt)).toString();
}

function lowBits(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) & lowBitMask;
}

function uniqueCreationId(tx: DbOrTx, now: number, guildId: string, id: number): string {
  for (let attempt = 0; ; attempt++) {
    const creationId = newCreationId(now, guildId, id, attempt);
    const taken = tx
      .select({ id: giveaways.id })
      .from(giveaways)
      .where(eq(giveaways.creationId, creationId))
      .get();
    if (!taken) return creationId;
  }
}

/**
 * When the giveaway's post went up: the message's snowflake time, else its planned end minus its
 * duration. An edit or an early end moves `endsAt`, never the message, so the snowflake wins.
 */
export function giveawayOpenedAt(
  row: Pick<Giveaway, 'messageId' | 'endsAt' | 'durationMs'>,
): number | null {
  const posted = snowflakeTime(row.messageId);
  if (posted !== null) return posted;
  return row.endsAt !== null && row.durationMs !== null ? row.endsAt - row.durationMs : null;
}

// --- Creating -------------------------------------------------------------------------------

function insertRoles(tx: DbOrTx, row: GiveawayKey, roles: Partial<GiveawayRoleRules>): void {
  const plain = (kind: GiveawayRoleKind, ids: string[] | undefined) =>
    (ids ?? []).map((roleId) => ({ kind, roleId, bonus: 0 }));
  const rows = [
    ...plain('required', roles.requiredRoleIds),
    ...plain('blocked', roles.blockedRoleIds),
    ...plain('bypass', roles.bypassRoleIds),
    ...(roles.bonus ?? []).map(({ roleId, bonus }) => ({
      kind: 'bonus' as const,
      roleId,
      bonus,
    })),
  ].map((rule) => ({ guildId: row.guildId, giveawayId: row.id, ...rule }));
  if (rows.length > 0) tx.insert(giveawayRoles).values(rows).run();
}

/**
 * Queues a giveaway, once per `creationId`: a repeat returns the first one. It is `scheduled`
 * (due at `startsAt`) when it starts later, else `publishing` (due now). Numbered per server.
 */
export function queueGiveaway(db: Db, details: NewGiveaway, now: number): Giveaway {
  const { roles, startsAt, ...fields } = details;
  const scheduled = startsAt !== undefined && startsAt !== null && startsAt > now;
  return db.transaction((tx) => {
    const row = tx
      .insert(giveaways)
      .values({
        ...fields,
        id: sql<number>`(select coalesce(max(${giveaways.id}), 0) + 1 from ${giveaways} where ${giveaways.guildId} = ${details.guildId})`,
        status: scheduled ? 'scheduled' : 'publishing',
        startsAt: scheduled ? startsAt : null,
        nextSyncAt: scheduled ? startsAt : now,
      })
      .onConflictDoNothing({ target: giveaways.creationId })
      .returning()
      .get();
    if (row) {
      insertRoles(tx, row, roles ?? {});
      return row;
    }
    const saved = tx
      .select()
      .from(giveaways)
      .where(eq(giveaways.creationId, details.creationId))
      .get();
    if (!saved) throw new Error('Could not queue the giveaway');
    return saved;
  });
}

/** Scheduled, publishing and open giveaways of a server: what its live limit counts. */
export function liveGiveawayCount(db: DbOrTx, guildId: string): number {
  return (
    db
      .select({ n: count() })
      .from(giveaways)
      .where(and(eq(giveaways.guildId, guildId), inArray(giveaways.status, liveStatuses)))
      .get()?.n ?? 0
  );
}

// --- Reading --------------------------------------------------------------------------------

/** Whether a giveaway that has not ended yet gives this role to its winners. */
export function isLiveWinnerRole(db: DbOrTx, guildId: string, roleId: string): boolean {
  return (
    db
      .select({ id: giveaways.id })
      .from(giveaways)
      .where(
        and(
          eq(giveaways.guildId, guildId),
          eq(giveaways.winnerRoleId, roleId),
          inArray(giveaways.status, liveStatuses),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function getGiveaway(db: DbOrTx, guildId: string, id: number): Giveaway | undefined {
  return db.select().from(giveaways).where(identity({ guildId, id })).get();
}

export function giveawayRules(db: DbOrTx, guildId: string, id: number): GiveawayRoleRules {
  const rules: GiveawayRoleRules = {
    requiredRoleIds: [],
    blockedRoleIds: [],
    bypassRoleIds: [],
    bonus: [],
  };
  const rows = db
    .select({ kind: giveawayRoles.kind, roleId: giveawayRoles.roleId, bonus: giveawayRoles.bonus })
    .from(giveawayRoles)
    .where(and(eq(giveawayRoles.guildId, guildId), eq(giveawayRoles.giveawayId, id)))
    .orderBy(asc(sql`rowid`))
    .all();
  for (const { kind, roleId, bonus } of rows) {
    if (kind === 'required') rules.requiredRoleIds.push(roleId);
    else if (kind === 'blocked') rules.blockedRoleIds.push(roleId);
    else if (kind === 'bypass') rules.bypassRoleIds.push(roleId);
    else rules.bonus.push({ roleId, bonus });
  }
  return rules;
}

/** Everyone the giveaway ever drew, replaced ones included, by round then draw order. */
export function giveawayWinners(db: DbOrTx, guildId: string, id: number): GiveawayWinner[] {
  return db
    .select()
    .from(winnerTable)
    .where(winnersOf({ guildId, id }))
    .orderBy(...winnerOrder)
    .all();
}

/** The user IDs of `rows` in one of `states`: by default the current winners. */
export function giveawayWinnerIds(
  rows: readonly GiveawayWinner[],
  states: readonly GiveawayWinnerState[] = ['won', 'claimed'],
): string[] {
  return rows.filter((row) => states.includes(row.state)).map((row) => row.userId);
}

/** The winners that still hold their place (not replaced by a reroll or a claim redraw). */
export function currentWinners(rows: readonly GiveawayWinner[]): GiveawayWinner[] {
  return rows.filter((row) => row.state !== 'replaced');
}

/** Live giveaways (scheduled, publishing, open) and any whose post the bot cannot reach. */
export function activeGiveaways(db: DbOrTx, guildId: string): Giveaway[] {
  return db
    .select()
    .from(giveaways)
    .where(
      and(
        eq(giveaways.guildId, guildId),
        or(
          inArray(giveaways.status, liveStatuses),
          and(ne(giveaways.status, 'deleted'), gt(giveaways.accessFailures, 0)),
        ),
      ),
    )
    .orderBy(
      asc(sql`coalesce(${giveaways.endsAt}, ${giveaways.startsAt} + ${giveaways.durationMs})`),
      asc(giveaways.id),
    )
    .all();
}

export interface GiveawaySearch {
  statuses?: GiveawayStatus[];
  /** Matches the prize, or the number with or without its `#`. */
  text?: string;
  limit: number;
}

/** A server's giveaways matching `text`, newest first: autocomplete and `/giveaway list`. */
export function searchGiveaways(db: DbOrTx, guildId: string, search: GiveawaySearch): Giveaway[] {
  const text = search.text?.trim() ?? '';
  const number = /^#?(\d{1,9})$/.exec(text);
  const pattern = `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  return db
    .select()
    .from(giveaways)
    .where(
      and(
        eq(giveaways.guildId, guildId),
        search.statuses ? inArray(giveaways.status, search.statuses) : undefined,
        text === ''
          ? undefined
          : or(
              sql`${giveaways.prize} like ${pattern} escape '\\'`,
              number ? eq(giveaways.id, Number(number[1])) : undefined,
            ),
      ),
    )
    .orderBy(desc(giveaways.id))
    .limit(search.limit)
    .all();
}

// --- Entries --------------------------------------------------------------------------------

/**
 * Enters `userId` with `weight` entries, once. Refused when the giveaway is not open or its time
 * is up (`closed`) or it holds `giveaway.maxEntries` entrants (`full`). In a drop every entrant
 * wins: the entry that fills the last place ends it in the same transaction (`ended: true`).
 * `joinedAt`, when they joined the server, is kept for the loyalty bonus.
 */
export function enterGiveaway(
  db: Db,
  row: GiveawayKey,
  userId: string,
  weight: number,
  now: number,
  joinedAt: number | null = null,
): EnterOutcome {
  if (!Number.isSafeInteger(weight) || weight < 1) {
    throw new RangeError(`Entry weight must be a positive integer, got ${weight}`);
  }
  return db.transaction((tx): EnterOutcome => {
    const current = tx.select().from(giveaways).where(identity(row)).get();
    if (current?.status !== 'open' || (current.endsAt !== null && current.endsAt <= now)) {
      return { kind: 'closed' };
    }
    const existing = tx
      .select({ entries: giveawayEntries.entries, removedAt: giveawayEntries.removedAt })
      .from(giveawayEntries)
      .where(entryKey(row, userId))
      .get();
    if (existing) {
      return existing.removedAt === null
        ? { kind: 'already', entries: existing.entries }
        : { kind: 'removed' };
    }

    const entrants = countEntrants(tx, row);
    const drop = current.kind === 'drop';
    if (drop && entrants >= current.winnerCount) return { kind: 'closed' };
    if (entrants >= giveaway.maxEntries) return { kind: 'full' };
    tx.insert(giveawayEntries)
      .values({
        guildId: row.guildId,
        giveawayId: row.id,
        userId,
        entries: weight,
        enteredAt: now,
        joinedAt,
      })
      .run();
    if (!drop || entrants + 1 < current.winnerCount) {
      return { kind: 'entered', entries: weight, ended: false };
    }

    const winners = tx
      .select({ userId: giveawayEntries.userId })
      .from(giveawayEntries)
      .where(entriesOf(row))
      .orderBy(...entryOrder)
      .all()
      .map((entry) => entry.userId);
    if (!settle(tx, current, { winners, entryCount: winners.length, poolHash: null }, now)) {
      throw new Error(`Could not settle drop #${row.id} in guild ${row.guildId}`);
    }
    return { kind: 'entered', entries: weight, ended: true };
  });
}

/** Takes the entrant out of an open classic giveaway; a drop's entrants cannot leave. */
export function leaveGiveaway(db: DbOrTx, row: GiveawayKey, userId: string): boolean {
  const open = db
    .select({ id: giveaways.id })
    .from(giveaways)
    .where(and(identity(row), eq(giveaways.status, 'open'), eq(giveaways.kind, 'classic')));
  const deleted = db
    .delete(giveawayEntries)
    .where(
      and(
        entriesOf(row),
        eq(giveawayEntries.userId, userId),
        inArray(giveawayEntries.giveawayId, open),
      ),
    )
    .run();
  return deleted.changes > 0;
}

/**
 * Staff removal from an open giveaway, drop or classic: the entry stays as a tombstone that is
 * never counted or drawn and keeps them from entering again (`removed`). Someone who never entered
 * gets the tombstone alone (`barred`); `already` when they were removed before. `closed` once the
 * giveaway is not open or its time is up, so a removal never lands while the draw is running.
 */
export function removeEntrant(
  db: Db,
  row: GiveawayKey,
  userId: string,
  now: number,
): RemoveOutcome {
  return db.transaction((tx): RemoveOutcome => {
    const current = tx.select().from(giveaways).where(identity(row)).get();
    if (current?.status !== 'open' || (current.endsAt !== null && current.endsAt <= now)) {
      return 'closed';
    }
    const existing = tx
      .select({ removedAt: giveawayEntries.removedAt })
      .from(giveawayEntries)
      .where(entryKey(row, userId))
      .get();
    if (!existing) {
      tx.insert(giveawayEntries)
        .values({
          guildId: row.guildId,
          giveawayId: row.id,
          userId,
          entries: 1,
          enteredAt: now,
          removedAt: now,
        })
        .run();
      return 'barred';
    }
    if (existing.removedAt !== null) return 'already';
    tx.update(giveawayEntries).set({ removedAt: now }).where(entryKey(row, userId)).run();
    return 'removed';
  });
}

/** Deletes one entry, on a drop too (`leaveGiveaway` refuses those); a staff removal stays. */
export function dropEntry(db: DbOrTx, row: GiveawayKey, userId: string): void {
  db.delete(giveawayEntries)
    .where(and(entriesOf(row), eq(giveawayEntries.userId, userId)))
    .run();
}

/**
 * A member left the server: their entries in its open giveaways go, but a staff removal stays, so
 * coming back does not lift it. Returns the giveaways touched.
 */
export function removeMemberEntries(db: DbOrTx, guildId: string, userId: string): number[] {
  const open = db
    .select({ id: giveaways.id })
    .from(giveaways)
    .where(and(eq(giveaways.guildId, guildId), eq(giveaways.status, 'open')));
  return db
    .delete(giveawayEntries)
    .where(
      and(
        eq(giveawayEntries.guildId, guildId),
        eq(giveawayEntries.userId, userId),
        isNull(giveawayEntries.removedAt),
        inArray(giveawayEntries.giveawayId, open),
      ),
    )
    .returning({ id: giveawayEntries.giveawayId })
    .all()
    .map((entry) => entry.id)
    .sort((a, b) => a - b);
}

export function entryOf(
  db: DbOrTx,
  row: GiveawayKey,
  userId: string,
): Omit<Entrant, 'userId'> | undefined {
  return db
    .select({
      entries: giveawayEntries.entries,
      enteredAt: giveawayEntries.enteredAt,
      joinedAt: giveawayEntries.joinedAt,
    })
    .from(giveawayEntries)
    .where(and(entriesOf(row), eq(giveawayEntries.userId, userId)))
    .get();
}

/** Whether staff removed or barred the member from this giveaway (they cannot enter again). */
export function isRemovedEntrant(db: DbOrTx, row: GiveawayKey, userId: string): boolean {
  return (
    db
      .select({ n: count() })
      .from(giveawayEntries)
      .where(
        and(
          eq(giveawayEntries.guildId, row.guildId),
          eq(giveawayEntries.giveawayId, row.id),
          eq(giveawayEntries.userId, userId),
          isNotNull(giveawayEntries.removedAt),
        ),
      )
      .get()?.n === 1
  );
}

/** The entrant's place in entry order, from 1, or undefined when they have not entered. */
export function entryPosition(db: DbOrTx, row: GiveawayKey, userId: string): number | undefined {
  const mine = db
    .select({ enteredAt: giveawayEntries.enteredAt, rowid: sql<number>`rowid` })
    .from(giveawayEntries)
    .where(and(entriesOf(row), eq(giveawayEntries.userId, userId)))
    .get();
  if (!mine) return undefined;
  const before =
    db
      .select({ n: count() })
      .from(giveawayEntries)
      .where(
        and(
          entriesOf(row),
          or(
            sql`${giveawayEntries.enteredAt} < ${mine.enteredAt}`,
            and(eq(giveawayEntries.enteredAt, mine.enteredAt), sql`rowid < ${mine.rowid}`),
          ),
        ),
      )
      .get()?.n ?? 0;
  return before + 1;
}

/** One page (from 0) of entrants in entry order, and how many there are in all. */
export function entrantsPage(
  db: DbOrTx,
  row: GiveawayKey,
  page: number,
  pageSize: number,
): { total: number; rows: Entrant[] } {
  const total = countEntrants(db, row);
  const rows = db
    .select({
      userId: giveawayEntries.userId,
      entries: giveawayEntries.entries,
      enteredAt: giveawayEntries.enteredAt,
      joinedAt: giveawayEntries.joinedAt,
    })
    .from(giveawayEntries)
    .where(entriesOf(row))
    .orderBy(...entryOrder)
    .limit(pageSize)
    .offset(Math.max(0, page) * pageSize)
    .all();
  return { total, rows };
}

/**
 * Everyone entered, with their entries as weight, in entry order, minus `exclude`. Draws use
 * `drawPool`, which adds the loyalty bonus.
 */
export function entrantPool(
  db: DbOrTx,
  row: GiveawayKey,
  exclude?: ReadonlySet<string>,
): PoolEntry[] {
  const pool = db
    .select({ userId: giveawayEntries.userId, weight: giveawayEntries.entries })
    .from(giveawayEntries)
    .where(entriesOf(row))
    .orderBy(...entryOrder)
    .all();
  return exclude ? pool.filter((entry) => !exclude.has(entry.userId)) : pool;
}

export function countEntrants(db: DbOrTx, row: GiveawayKey): number {
  return db.select({ n: count() }).from(giveawayEntries).where(entriesOf(row)).get()?.n ?? 0;
}

/** How many have entered and their entries in all, the weight a member's odds are read against. */
export function entryTotals(db: DbOrTx, row: GiveawayKey): { entrants: number; entries: number } {
  const totals = db
    .select({
      entrants: count(),
      entries: sql<number>`coalesce(sum(${giveawayEntries.entries}), 0)`,
    })
    .from(giveawayEntries)
    .where(entriesOf(row))
    .get();
  return { entrants: totals?.entrants ?? 0, entries: Number(totals?.entries ?? 0) };
}

/**
 * Imports a pre-button giveaway's reactors as one-entry entrants, once: clears `legacyReactions`
 * in the same transaction and marks the card for a rewrite. Undefined when already imported.
 */
export function importLegacyEntries(
  db: Db,
  row: GiveawayKey,
  userIds: readonly string[],
  now: number,
): Giveaway | undefined {
  return db.transaction((tx) => {
    const imported = tx
      .update(giveaways)
      .set({ legacyReactions: false, cardSyncedAt: null })
      .where(and(identity(row), eq(giveaways.status, 'open'), eq(giveaways.legacyReactions, true)))
      .returning()
      .get();
    if (!imported) return undefined;
    const room = Math.max(0, giveaway.maxEntries - countEntrants(tx, row));
    const ids = [...new Set(userIds)].slice(0, room);
    for (let start = 0; start < ids.length; start += insertChunk) {
      tx.insert(giveawayEntries)
        .values(
          ids.slice(start, start + insertChunk).map((userId) => ({
            guildId: row.guildId,
            giveawayId: row.id,
            userId,
            entries: 1,
            enteredAt: now,
          })),
        )
        .onConflictDoNothing()
        .run();
    }
    return imported;
  });
}

// --- Runner scheduling ----------------------------------------------------------------------

/** Giveaways due for a sync: open ones past their end first, then the longest waiting. */
export function dueGiveaways(db: DbOrTx, now: number, limit: number): Giveaway[] {
  return db
    .select()
    .from(giveaways)
    .where(lte(giveaways.nextSyncAt, now))
    .orderBy(
      sql`case when ${giveaways.status} = 'open' and ${giveaways.endsAt} <= ${now} then 0 else 1 end`,
      asc(giveaways.nextSyncAt),
      asc(giveaways.guildId),
      asc(giveaways.id),
    )
    .limit(limit)
    .all();
}

/**
 * The soonest the card may be edited again: after the debounce, and for a post older than
 * `giveaway.oldCardMs` (whose edits Discord rate limits) not before `oldCardRefreshMs` after the
 * last edit.
 */
export function cardRefreshAt(
  row: Pick<Giveaway, 'messageId' | 'endsAt' | 'durationMs' | 'cardSyncedAt'>,
  now: number,
): number {
  const soonest = now + giveaway.debounceMs;
  const openedAt = giveawayOpenedAt(row);
  if (row.cardSyncedAt === null || openedAt === null || now - openedAt < giveaway.oldCardMs) {
    return soonest;
  }
  return Math.max(soonest, row.cardSyncedAt + giveaway.oldCardRefreshMs);
}

/** Brings an open giveaway's card refresh forward (debounced), never pushing it later. */
export function requestGiveawayCardRefresh(db: DbOrTx, row: GiveawayKey, now: number): void {
  const current = db.select().from(giveaways).where(identity(row)).get();
  if (current) scheduleRefresh(db, current, now);
}

function scheduleRefresh(db: DbOrTx, row: Giveaway, now: number): void {
  const nextSyncAt = cardRefreshAt(row, now);
  db.update(giveaways)
    .set({ nextSyncAt })
    .where(
      and(
        identity(row),
        eq(giveaways.status, 'open'),
        eq(giveaways.accessFailures, 0),
        gt(giveaways.nextSyncAt, nextSyncAt),
      ),
    )
    .run();
}

/** Every pending sync runs now (at startup); a scheduled giveaway stays due at its start. */
export function refreshPendingGiveaways(db: DbOrTx, now: number): void {
  db.update(giveaways)
    .set({
      nextSyncAt: sql`case when ${giveaways.status} = 'scheduled' and ${giveaways.startsAt} > ${now} then ${giveaways.startsAt} else ${now} end`,
    })
    .where(and(isNotNull(giveaways.nextSyncAt), eq(giveaways.accessFailures, 0)))
    .run();
}

/** Applies `changes` only while the giveaway still has the status `row` was read with. */
export function updateGiveaway(
  db: DbOrTx,
  row: Pick<Giveaway, 'guildId' | 'id' | 'status'>,
  changes: GiveawayChanges,
): Giveaway | undefined {
  return db
    .update(giveaways)
    .set(changes)
    .where(and(identity(row), eq(giveaways.status, row.status)))
    .returning()
    .get();
}

/** A scheduled giveaway that is due starts publishing, with a creation ID from now. */
export function startScheduled(db: Db, row: GiveawayKey, now: number): Giveaway | undefined {
  return db.transaction((tx) =>
    tx
      .update(giveaways)
      .set({
        status: 'publishing',
        creationId: uniqueCreationId(tx, now, row.guildId, row.id),
        startsAt: null,
        nextSyncAt: now,
        accessFailures: 0,
      })
      .where(
        and(
          identity(row),
          eq(giveaways.status, 'scheduled'),
          or(isNull(giveaways.startsAt), lte(giveaways.startsAt, now)),
        ),
      )
      .returning()
      .get(),
  );
}

// --- Draws ----------------------------------------------------------------------------------

/**
 * Records `userIds` as round `round` winners and pays a coin prize. They get a claim deadline only
 * when a claim redraw could still follow it: the last round's winners keep their place unclaimed.
 */
function addWinners(tx: Tx, row: Giveaway, userIds: readonly string[], round: number, now: number) {
  const claimDeadline =
    row.claimWithinMs !== null && row.coinPrize === null && canRedrawClaims({ round })
      ? now + row.claimWithinMs
      : null;
  for (const userId of userIds) {
    tx.insert(winnerTable)
      .values({
        guildId: row.guildId,
        giveawayId: row.id,
        userId,
        round,
        drawnAt: now,
        claimDeadline,
      })
      .run();
    if (row.coinPrize !== null) {
      creditGiveawayPrize(tx, {
        guildId: row.guildId,
        userId,
        amount: row.coinPrize,
        giveawayId: row.id,
        now,
      });
    }
  }
}

function settle(tx: Tx, row: GiveawayKey, draw: DrawResult, now: number): Giveaway | undefined {
  const ended = tx
    .update(giveaways)
    .set({
      status: 'ended',
      round: 1,
      entryCount: draw.entryCount,
      poolHash: draw.poolHash,
      drawnAt: now,
      nextSyncAt: now,
      cardSyncedAt: null,
      accessFailures: 0,
    })
    .where(and(identity(row), eq(giveaways.status, 'open')))
    .returning()
    .get();
  if (ended) addWinners(tx, ended, draw.winners, 1, now);
  return ended;
}

/**
 * Ends an open giveaway with its draw: winners (round 1, claim deadlines), coins paid to each, all
 * or nothing. Undefined when it is no longer open (drawn, cancelled or deleted meanwhile).
 */
export function recordDraw(
  db: Db,
  row: GiveawayKey,
  draw: DrawResult,
  now: number,
): Giveaway | undefined {
  return db.transaction((tx) => settle(tx, row, draw, now));
}

/**
 * Starts the next round: `replaced` winners are retired and `winners` take new places. Only while
 * the giveaway is still at `row.round`, and only when every replaced one is a current winner
 * `replaceable` accepts; otherwise nothing changes and the result is undefined.
 */
function redraw(
  tx: Tx,
  row: Pick<Giveaway, 'guildId' | 'id' | 'round'>,
  change: Redraw,
  now: number,
  replaceable: (winner: GiveawayWinner) => boolean,
): Giveaway | undefined {
  const current = new Map(
    tx
      .select()
      .from(winnerTable)
      .where(and(winnersOf(row), ne(winnerTable.state, 'replaced')))
      .all()
      .map((winner) => [winner.userId, winner]),
  );
  for (const userId of change.replaced) {
    const winner = current.get(userId);
    if (!winner || !replaceable(winner)) return undefined;
  }
  const next = tx
    .update(giveaways)
    .set({
      round: sql`${giveaways.round} + 1`,
      poolHash: change.poolHash,
      nextSyncAt: now,
      cardSyncedAt: null,
      accessFailures: 0,
    })
    .where(and(identity(row), eq(giveaways.status, 'ended'), eq(giveaways.round, row.round)))
    .returning()
    .get();
  if (!next) return undefined;
  if (change.replaced.length > 0) {
    tx.update(winnerTable)
      .set({ state: 'replaced', replacedAt: now })
      .where(and(winnersOf(row), inArray(winnerTable.userId, change.replaced)))
      .run();
  }
  addWinners(tx, next, change.winners, next.round, now);
  return next;
}

/**
 * A staff reroll of an ended classic giveaway without a coin prize: `replaced` (current winners,
 * claimed ones included) give way to `winners`, who must never have been drawn. Undefined when the
 * giveaway moved on since `row` was read (another reroll or a claim redraw), while its latest round
 * is not announced yet, or when nothing changes.
 */
export function recordReroll(
  db: Db,
  row: Pick<Giveaway, 'guildId' | 'id' | 'round'>,
  reroll: Redraw,
  now: number,
): Giveaway | undefined {
  if (reroll.replaced.length === 0 && reroll.winners.length === 0) return undefined;
  return db.transaction((tx) => {
    const current = tx.select().from(giveaways).where(identity(row)).get();
    if (
      current?.kind !== 'classic' ||
      current.coinPrize !== null ||
      current.announcedRound < current.round
    ) {
      return undefined;
    }
    return redraw(tx, row, reroll, now, () => true);
  });
}

/**
 * Settles the claim deadlines passed at `now`: each of `replaced` (expired winners) gives way and
 * `winners` start a new round; every other expired winner keeps the place with no deadline, so
 * nothing retries it. Both lists empty: no one could replace them (or the redraws ran out), and all
 * expired winners are kept. Undefined when nothing expired or the giveaway moved on since `row`.
 * Deadlines are judged at `now`; the new round is stamped (and its windows run) from `drawnAt`.
 */
export function recordClaimRedraw(
  db: Db,
  row: Pick<Giveaway, 'guildId' | 'id' | 'round'>,
  redrawn: Redraw,
  now: number,
  drawnAt = now,
): Giveaway | undefined {
  return db.transaction((tx) => {
    const current = tx.select().from(giveaways).where(identity(row)).get();
    if (current?.status !== 'ended' || current.round !== row.round) return undefined;
    const expired = expiredClaims(tx, row, now);
    if (expired.length === 0) return undefined;
    const expiredIds = new Set(expired.map((winner) => winner.userId));

    let next: Giveaway | undefined;
    if (redrawn.replaced.length > 0 || redrawn.winners.length > 0) {
      next = redraw(tx, row, redrawn, drawnAt, (winner) => expiredIds.has(winner.userId));
      if (!next) return undefined;
    } else {
      next = tx
        .update(giveaways)
        .set({ nextSyncAt: drawnAt, cardSyncedAt: null, accessFailures: 0 })
        .where(and(identity(row), eq(giveaways.status, 'ended')))
        .returning()
        .get();
    }
    const replaced = new Set(redrawn.replaced);
    const kept = [...expiredIds].filter((userId) => !replaced.has(userId));
    if (kept.length > 0) {
      tx.update(winnerTable)
        .set({ claimDeadline: null })
        .where(and(winnersOf(row), eq(winnerTable.state, 'won'), inArray(winnerTable.userId, kept)))
        .run();
    }
    return next;
  });
}

/** Whether a claim redraw may still replace unclaimed winners (`giveaway.maxClaimRedraws`). */
export function canRedrawClaims(row: Pick<Giveaway, 'round'>): boolean {
  return row.round <= giveaway.maxClaimRedraws;
}

/**
 * A winner claims their prize before the deadline. `expired` after it (and for a place a claim
 * redraw took), `already` once claimed, `closed` unless the giveaway has ended.
 */
export function claimPrize(db: Db, row: GiveawayKey, userId: string, now: number): ClaimOutcome {
  return db.transaction((tx): ClaimOutcome => {
    const current = tx.select().from(giveaways).where(identity(row)).get();
    if (current?.status !== 'ended') return 'closed';
    const winner = tx
      .select()
      .from(winnerTable)
      .where(and(winnersOf(row), eq(winnerTable.userId, userId)))
      .get();
    if (!winner) return 'not-winner';
    if (winner.state === 'claimed') return 'already';
    if (winner.state === 'replaced') {
      const missed =
        winner.claimedAt === null &&
        winner.claimDeadline !== null &&
        winner.replacedAt !== null &&
        winner.claimDeadline <= winner.replacedAt;
      return missed ? 'expired' : 'not-winner';
    }
    if (winner.claimDeadline !== null && winner.claimDeadline <= now) return 'expired';
    const claimed = tx
      .update(winnerTable)
      .set({ state: 'claimed', claimedAt: now })
      .where(
        and(
          winnersOf(row),
          eq(winnerTable.userId, userId),
          eq(winnerTable.state, 'won'),
          or(isNull(winnerTable.claimDeadline), gt(winnerTable.claimDeadline, now)),
        ),
      )
      .run();
    if (claimed.changes === 0) return 'expired';
    // The ended card shows who claimed: re-render it (spaced like any edit of an old card).
    const refreshAt = cardRefreshAt(current, now);
    tx.update(giveaways)
      .set({
        cardSyncedAt: null,
        nextSyncAt: sql`min(coalesce(${giveaways.nextSyncAt}, ${refreshAt}), ${refreshAt})`,
      })
      .where(and(identity(row), eq(giveaways.status, 'ended'), eq(giveaways.accessFailures, 0)))
      .run();
    return 'claimed';
  });
}

/** Winners who did not claim by their deadline, as of `now`. */
export function expiredClaims(db: DbOrTx, row: GiveawayKey, now: number): GiveawayWinner[] {
  return db
    .select()
    .from(winnerTable)
    .where(and(winnersOf(row), eq(winnerTable.state, 'won'), lte(winnerTable.claimDeadline, now)))
    .orderBy(...winnerOrder)
    .all();
}

/**
 * Starts the claim windows of the rounds not announced yet again from `now`: the Claim button is on
 * the announcement, so a late one must not cost its winners any time. Marks the card for a rewrite
 * when a deadline moved, and returns the giveaway as it is then.
 */
export function renewClaimWindows(db: Db, row: Giveaway, now: number): Giveaway {
  if (row.claimWithinMs === null || row.announcedRound >= row.round) return row;
  const claimDeadline = now + row.claimWithinMs;
  return db.transaction((tx) => {
    const renewed = tx
      .update(winnerTable)
      .set({ claimDeadline })
      .where(
        and(
          winnersOf(row),
          eq(winnerTable.state, 'won'),
          gt(winnerTable.round, row.announcedRound),
          // Never matches a null deadline: a place that can't be redrawn stays without one.
          lt(winnerTable.claimDeadline, claimDeadline),
        ),
      )
      .run();
    if (renewed.changes === 0) return row;
    return updateGiveaway(tx, row, { cardSyncedAt: null }) ?? row;
  });
}

/** The earliest claim deadline still running, for the runner to wake at. */
export function nextClaimDeadline(db: DbOrTx, row: GiveawayKey): number | null {
  return (
    db
      .select({ at: min(winnerTable.claimDeadline) })
      .from(winnerTable)
      .where(and(winnersOf(row), eq(winnerTable.state, 'won')))
      .get()?.at ?? null
  );
}

export function markAnnounced(db: DbOrTx, row: GiveawayKey, round: number): void {
  db.update(giveaways)
    .set({ announcedRound: round })
    .where(and(identity(row), sql`${giveaways.announcedRound} < ${round}`))
    .run();
}

/** Stamps the winner's DM before it is sent: true only for the one call that stamps it. */
export function markDmAttempted(
  db: DbOrTx,
  row: GiveawayKey,
  userId: string,
  now: number,
): boolean {
  return (
    db
      .update(winnerTable)
      .set({ dmAt: now })
      .where(and(winnersOf(row), eq(winnerTable.userId, userId), isNull(winnerTable.dmAt)))
      .run().changes > 0
  );
}

// --- Staff actions --------------------------------------------------------------------------

/** Moves an open giveaway's end to now; the runner draws it on its next scan. */
export function endGiveawayNow(db: DbOrTx, row: GiveawayKey, now: number): Giveaway | undefined {
  return db
    .update(giveaways)
    .set({ endsAt: now, nextSyncAt: now, cardSyncedAt: null })
    .where(
      and(
        identity(row),
        eq(giveaways.status, 'open'),
        or(isNull(giveaways.endsAt), gt(giveaways.endsAt, now)),
      ),
    )
    .returning()
    .get();
}

/**
 * Cancels a scheduled, publishing or open giveaway. A scheduled one keeps `startsAt` and has no
 * message: the runner reads that as never posted.
 */
export function cancelGiveaway(
  db: DbOrTx,
  guildId: string,
  id: number,
  now: number,
): Giveaway | undefined {
  return db
    .update(giveaways)
    .set({ status: 'cancelled', nextSyncAt: now, cardSyncedAt: null, accessFailures: 0 })
    .where(and(identity({ guildId, id }), inArray(giveaways.status, liveStatuses)))
    .returning()
    .get();
}

/**
 * Edits an open giveaway (before its end) or a scheduled one. A drop's winner count is fixed, and
 * a new end must be after `now`. Undefined when refused. An open card is re-rendered right away.
 */
export function editGiveaway(
  db: Db,
  guildId: string,
  id: number,
  changes: GiveawayEdit,
  now: number,
): Giveaway | undefined {
  return db.transaction((tx) => {
    const current = getGiveaway(tx, guildId, id);
    if (!current) return undefined;
    const open = current.status === 'open';
    if (!open && current.status !== 'scheduled') return undefined;
    if (open && current.endsAt !== null && current.endsAt <= now) return undefined;
    if (
      changes.winnerCount !== undefined &&
      changes.winnerCount !== current.winnerCount &&
      current.kind !== 'classic'
    ) {
      return undefined;
    }
    if (changes.endsAt !== undefined && changes.endsAt <= now) return undefined;

    const set: GiveawayChanges = { cardSyncedAt: null };
    if (open) set.nextSyncAt = now;
    if (changes.prize !== undefined) set.prize = changes.prize;
    if (changes.description !== undefined) set.description = changes.description;
    if (changes.winnerCount !== undefined) set.winnerCount = changes.winnerCount;
    if (changes.repeatEveryMs !== undefined) set.repeatEveryMs = changes.repeatEveryMs;
    if (changes.endsAt !== undefined) {
      if (open) set.endsAt = changes.endsAt;
      else set.durationMs = changes.endsAt - now;
    }
    return updateGiveaway(tx, current, set);
  });
}

/**
 * Queues the next run of an ended repeating giveaway, once (`repeatedAt` is stamped in the same
 * transaction): same settings and role rules, no entries, scheduled for `repeatEveryMs` after this
 * one opened (or now, when that has passed).
 */
export function spawnRepeat(db: Db, row: GiveawayKey, now: number): Giveaway | undefined {
  return db.transaction((tx) => {
    const source = tx
      .update(giveaways)
      .set({ repeatedAt: now })
      .where(
        and(
          identity(row),
          eq(giveaways.status, 'ended'),
          isNotNull(giveaways.repeatEveryMs),
          isNull(giveaways.repeatedAt),
        ),
      )
      .returning()
      .get();
    if (!source || source.repeatEveryMs === null) return undefined;

    const startsAt = Math.max(now, (giveawayOpenedAt(source) ?? now) + source.repeatEveryMs);
    const id =
      (tx
        .select({ last: sql<number | null>`max(${giveaways.id})` })
        .from(giveaways)
        .where(eq(giveaways.guildId, source.guildId))
        .get()?.last ?? 0) + 1;
    const next = tx
      .insert(giveaways)
      .values({
        id,
        guildId: source.guildId,
        channelId: source.channelId,
        hostId: source.hostId,
        prize: source.prize,
        description: source.description,
        kind: source.kind,
        winnerCount: source.winnerCount,
        sponsorId: source.sponsorId,
        durationMs: source.durationMs,
        pingRoleId: source.pingRoleId,
        winnerRoleId: source.winnerRoleId,
        coinPrize: source.coinPrize,
        minAccountAgeMs: source.minAccountAgeMs,
        minMemberAgeMs: source.minMemberAgeMs,
        boostersOnly: source.boostersOnly,
        requireAllRoles: source.requireAllRoles,
        loyalty: source.loyalty,
        claimWithinMs: source.claimWithinMs,
        repeatEveryMs: source.repeatEveryMs,
        creationId: uniqueCreationId(tx, now, source.guildId, id),
        status: 'scheduled',
        startsAt,
        nextSyncAt: startsAt,
      })
      .returning()
      .get();
    const rules = tx
      .select()
      .from(giveawayRoles)
      .where(
        and(eq(giveawayRoles.guildId, source.guildId), eq(giveawayRoles.giveawayId, source.id)),
      )
      .orderBy(asc(sql`rowid`))
      .all();
    if (rules.length > 0) {
      tx.insert(giveawayRoles)
        .values(rules.map((rule) => ({ ...rule, giveawayId: next.id })))
        .run();
    }
    return next;
  });
}

/** The posts were deleted: their giveaways are gone for good. */
export function cancelGiveawayPosts(db: DbOrTx, guildId: string, messageIds: string[]): void {
  db.update(giveaways)
    .set({ status: 'deleted', nextSyncAt: null, accessFailures: 0 })
    .where(
      and(
        eq(giveaways.guildId, guildId),
        inArray(giveaways.messageId, messageIds),
        inArray(giveaways.status, ['publishing', 'open']),
      ),
    )
    .run();
}

/**
 * Deletes the entries of giveaways that finished (drawn, or due to end, for a cancelled or deleted
 * one) before `before`. Winners and the giveaways themselves stay. Returns the entries deleted.
 */
export function pruneGiveawayEntries(db: DbOrTx, before: number): number {
  const finished = db
    .select({ one: sql`1` })
    .from(giveaways)
    .where(
      and(
        eq(giveaways.guildId, giveawayEntries.guildId),
        eq(giveaways.id, giveawayEntries.giveawayId),
        inArray(giveaways.status, finishedStatuses),
        sql`coalesce(${giveaways.drawnAt}, ${giveaways.endsAt}) < ${before}`,
      ),
    );
  return db.delete(giveawayEntries).where(exists(finished)).run().changes;
}
