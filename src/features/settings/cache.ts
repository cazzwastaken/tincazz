import { eq, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/index.js';
import { watchRowChanges } from '../../db/row-changes.js';
import { guildSettings } from '../../db/schema.js';

/**
 * An in-memory copy of each server's `guild_settings` row, for the reads that run on every message
 * and every reaction (the prefix, the honeypot channel, the hall channel). A leaf module (database
 * only), so any feature's store may import it.
 *
 * Nothing has to invalidate it by hand: `watchRowChanges` drops a server's copy on every insert,
 * update and delete of its row on this connection, whoever writes it. The copy is per database
 * object, and a read inside a transaction goes to the database and is not kept, so a transaction
 * that rolls back leaves nothing stale behind.
 */

export type GuildSettingsRow = Readonly<typeof guildSettings.$inferSelect>;

/** Above this many servers the copies are dropped and read again as needed. */
export const settingsCacheLimit = 10_000;

interface Cache {
  /** null: the server has no row. */
  rows: Map<string, GuildSettingsRow | null>;
  read: (guildId: string) => GuildSettingsRow | undefined;
}

const caches = new WeakMap<Db, Cache>();

function readRow(db: DbOrTx, guildId: string): GuildSettingsRow | undefined {
  return db.select().from(guildSettings).where(eq(guildSettings.guildId, guildId)).get();
}

function cacheOf(db: Db): Cache {
  const existing = caches.get(db);
  if (existing) return existing;
  const rows: Cache['rows'] = new Map();
  watchRowChanges(
    db,
    { name: 'guild_settings', table: guildSettings, keys: [guildSettings.guildId] },
    (guildId) => rows.delete(guildId as string),
  );
  const statement = db
    .select()
    .from(guildSettings)
    .where(eq(guildSettings.guildId, sql.placeholder('guildId')))
    .prepare();
  const cache: Cache = { rows, read: (guildId) => statement.get({ guildId }) };
  caches.set(db, cache);
  return cache;
}

/**
 * The server's `guild_settings` row (frozen), or undefined when it has none. Use it for a read on
 * a hot path; anything that writes right after reading may keep reading the table.
 */
export function cachedGuildSettings(db: DbOrTx, guildId: string): GuildSettingsRow | undefined {
  // A transaction object, an open transaction or a closed database: read (or throw) as before.
  if (!('$client' in db) || db.$client.inTransaction || !db.$client.open) {
    return readRow(db, guildId);
  }
  const cache = cacheOf(db);
  const cached = cache.rows.get(guildId);
  if (cached !== undefined) return cached ?? undefined;
  const row = cache.read(guildId);
  if (cache.rows.size >= settingsCacheLimit) cache.rows.clear();
  cache.rows.set(guildId, row ? Object.freeze(row) : null);
  return row;
}
