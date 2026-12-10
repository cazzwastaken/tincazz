import { container } from '@sapphire/framework';
import { type Client, RESTJSONErrorCodes } from 'discord.js';
import { eq, lte } from 'drizzle-orm';
import { compactDatabase } from '../../db/index.js';
import { departedGuilds, jobRuns } from '../../db/schema.js';
import type { Job } from '../scheduler/runner.js';
import { guildCleanup } from './config.js';
import {
  clearCachedMarks,
  knownGuildIds,
  markGuildDeparted,
  markGuildPresent,
} from './departures.js';
import { purgeGuild } from './purge.js';

/** The `job_runs` row holding when the marking guards first blocked a run (its time). */
const blockedMarker = 'guild-cleanup:blocked';

/** The answers that confirm the bot is not in a server: it is gone, or the bot cannot see it. */
const absentCodes: ReadonlySet<unknown> = new Set([
  RESTJSONErrorCodes.UnknownGuild,
  RESTJSONErrorCodes.MissingAccess,
]);

function errorCode(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}

/**
 * Daily: marks servers the bot is no longer in and deletes their data once the mark is older than
 * the grace period and Discord confirms the bot is not in the server. Presence is membership of
 * the guild cache, which holds every server from the gateway's READY, unavailable ones (outages)
 * included. The job marks nothing while it can see none of the servers with data (a wrong token or
 * database would look like that).
 */
export function createGuildCleanupJob(): Job {
  return {
    name: 'guild-cleanup',
    everyMs: 86_400_000,
    async run(client: Client<true>, now: number): Promise<boolean> {
      const { db, logger } = container;
      const cache = client.guilds.cache;

      clearCachedMarks(db, cache);
      const marked = new Set(
        db
          .select({ guildId: departedGuilds.guildId })
          .from(departedGuilds)
          .all()
          .map((row) => row.guildId),
      );

      let ok = true;
      const known = knownGuildIds(db);
      const unmarked = known.filter((id) => !marked.has(id));
      const candidates = unmarked.filter((id) => !cache.has(id));
      // Missing servers are only marked when that looks like real removals and not a wrong token,
      // a wrong database or a half-filled cache. A block that lasts `guardMs` is taken as real
      // (the bot was removed while it was offline, or from every server), so the data still drains.
      let blocked: string | undefined;
      if (candidates.length > 0 && cache.size === 0) {
        blocked = `the guild cache is empty and ${known.length} servers have data`;
      } else if (candidates.length > 0 && !known.some((id) => cache.has(id))) {
        blocked = `none of ${known.length} known servers is in the cache`;
      } else if (
        candidates.length > guildCleanup.safeMarks &&
        candidates.length > guildCleanup.maxMarkRatio * unmarked.length
      ) {
        blocked = `${candidates.length} of ${unmarked.length} known servers are missing from the cache`;
      }
      let mark = candidates;
      if (blocked === undefined) {
        db.delete(jobRuns).where(eq(jobRuns.name, blockedMarker)).run();
      } else {
        const since = db.select().from(jobRuns).where(eq(jobRuns.name, blockedMarker)).get();
        if (!since) {
          db.insert(jobRuns).values({ name: blockedMarker, lastRunAt: now }).run();
        }
        if (since && now - since.lastRunAt >= guildCleanup.guardMs) {
          logger.warn(`guild cleanup: ${blocked} for over a week; marking them as removed`);
          db.delete(jobRuns).where(eq(jobRuns.name, blockedMarker)).run();
        } else {
          logger.warn(`guild cleanup: ${blocked}; marking none`);
          ok = false;
          mark = [];
        }
      }
      for (const id of mark) markGuildDeparted(db, id, now);

      let purged = false;
      const cutoff = now - guildCleanup.graceMs;
      const due = db
        .select()
        .from(departedGuilds)
        .where(lte(departedGuilds.departedAt, cutoff))
        .all();
      for (const { guildId } of due) {
        if (cache.has(guildId)) continue;
        try {
          await client.guilds.fetch({ guild: guildId, force: true });
          markGuildPresent(db, guildId);
          logger.info(`guild cleanup: server ${guildId} can still be fetched; keeping its data`);
          continue;
        } catch (error) {
          if (!absentCodes.has(errorCode(error))) {
            logger.warn(`guild cleanup: could not confirm the bot left server ${guildId}`, error);
            ok = false;
            continue;
          }
        }
        // The fetch awaited: the bot may be back, or a live removal may have restarted the mark.
        if (cache.has(guildId)) continue;
        const mark = db
          .select()
          .from(departedGuilds)
          .where(eq(departedGuilds.guildId, guildId))
          .get();
        if (!mark || mark.departedAt > cutoff) continue;
        purgeGuild(db, guildId);
        purged = true;
        logger.info(
          `guild cleanup: deleted the data of server ${guildId}, removed since ${new Date(mark.departedAt).toISOString()}`,
        );
      }
      if (purged) compactDatabase(db);
      return ok;
    },
  };
}
