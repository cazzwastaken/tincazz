import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { eq, like, sql } from 'drizzle-orm';
import { jobRuns, socialActions, wallets } from '../../db/schema.js';
import type { Job } from '../scheduler/runner.js';
import { reconcileGuild } from './reconcile.js';

const reconcileEveryMs = 86_400_000;

const markerPrefix = 'member-reconcile:';

/** Whether the server has anything to reconcile: a wallet or a social action count. */
function hasMemberData(guildId: string): boolean {
  const { db } = container;
  return (
    db.select({ one: sql`1` }).from(wallets).where(eq(wallets.guildId, guildId)).limit(1).get() !==
      undefined ||
    db
      .select({ one: sql`1` })
      .from(socialActions)
      .where(eq(socialActions.guildId, guildId))
      .limit(1)
      .get() !== undefined
  );
}

/**
 * Runs every tick; each guild with wallets or social action counts (a server may have counts and
 * no wallets) has its own daily marker, so only due guilds are fetched. The tick itself stays
 * cheap: one query reads every marker, and only a server that is due is looked up in the tables
 * (two primary-key probes, not a scan of every wallet and count).
 */
export function createMemberReconcileJob(): Job {
  return {
    name: 'member-reconcile',
    everyMs: 0,
    async run(client: Client<true>, now: number): Promise<boolean> {
      const lastRuns = new Map(
        container.db
          .select()
          .from(jobRuns)
          .where(like(jobRuns.name, `${markerPrefix}%`))
          .all()
          .map((row) => [row.name, row.lastRunAt]),
      );
      let ok = true;
      for (const [id, guild] of client.guilds.cache) {
        const name = `${markerPrefix}${id}`;
        const last = lastRuns.get(name);
        if (last !== undefined && now - last < reconcileEveryMs) continue;
        try {
          if (!hasMemberData(id)) continue;
          if (!(await reconcileGuild(container.db, guild, now))) {
            ok = false;
            continue;
          }
          container.db
            .insert(jobRuns)
            .values({ name, lastRunAt: now })
            .onConflictDoUpdate({ target: jobRuns.name, set: { lastRunAt: now } })
            .run();
        } catch (error) {
          container.logger.warn(`reconcile: guild ${id} failed`, error);
          ok = false;
        }
      }
      return ok;
    },
  };
}
