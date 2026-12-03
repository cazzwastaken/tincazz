import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { departedGuilds } from '../../db/schema.js';
import { guildTables } from './purge.js';

/** Marks a server as left by the bot. Keeps the first time if it is already marked. */
export function markGuildDeparted(db: DbOrTx, guildId: string, now: number): void {
  db.insert(departedGuilds).values({ guildId, departedAt: now }).onConflictDoNothing().run();
}

/** Clears the mark of a server the bot is in again. Returns whether there was one. */
export function markGuildPresent(db: DbOrTx, guildId: string): boolean {
  return (
    db
      .delete(departedGuilds)
      .where(eq(departedGuilds.guildId, guildId))
      .returning({ guildId: departedGuilds.guildId })
      .get() !== undefined
  );
}

/** Every server with data stored, from every table keyed by server. */
export function knownGuildIds(db: DbOrTx): string[] {
  const ids = new Set<string>();
  for (const table of guildTables) {
    if (table === departedGuilds) continue;
    for (const { id } of db.selectDistinct({ id: table.guildId }).from(table).all()) {
      if (id !== null) ids.add(id);
    }
  }
  return [...ids];
}
