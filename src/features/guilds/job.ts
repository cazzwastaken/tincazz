import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { lte } from 'drizzle-orm';
import { departedGuilds } from '../../db/schema.js';
import type { Job } from '../scheduler/runner.js';
import { guildCleanup } from './config.js';
import { knownGuildIds, markGuildDeparted, markGuildPresent } from './departures.js';
import { purgeGuild } from './purge.js';

/**
 * Daily: marks servers the bot is no longer in and deletes their data once the mark is older than
 * the grace period. Presence is membership of the guild cache, which holds every server from the
 * gateway's READY, unavailable ones (outages) included. Runs without awaiting, so a server added
 * back mid-run cannot slip between the check and the delete.
 */
export function createGuildCleanupJob(): Job {
  return {
    name: 'guild-cleanup',
    everyMs: 86_400_000,
    async run(client: Client<true>, now: number): Promise<boolean> {
      const { db, logger } = container;
      const cache = client.guilds.cache;
      if (cache.size === 0) {
        logger.warn('guild cleanup: the guild cache is empty, skipping');
        return false;
      }

      const marked = new Set<string>();
      for (const { guildId } of db.select().from(departedGuilds).all()) {
        if (cache.has(guildId)) markGuildPresent(db, guildId);
        else marked.add(guildId);
      }

      let ok = true;
      const known = knownGuildIds(db);
      const candidates = known.filter((id) => !cache.has(id) && !marked.has(id));
      if (
        candidates.length > guildCleanup.safeMarks &&
        candidates.length > guildCleanup.maxMarkRatio * known.length
      ) {
        logger.warn(
          `guild cleanup: ${candidates.length} of ${known.length} known servers are missing from the cache; marking none`,
        );
        ok = false;
      } else {
        for (const id of candidates) markGuildDeparted(db, id, now);
      }

      const due = db
        .select()
        .from(departedGuilds)
        .where(lte(departedGuilds.departedAt, now - guildCleanup.graceMs))
        .all();
      for (const { guildId, departedAt } of due) {
        if (cache.has(guildId)) continue;
        purgeGuild(db, guildId);
        logger.info(
          `guild cleanup: deleted the data of server ${guildId}, removed since ${new Date(departedAt).toISOString()}`,
        );
      }
      return ok;
    },
  };
}
