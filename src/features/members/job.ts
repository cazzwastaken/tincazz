import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { eq } from 'drizzle-orm';
import { jobRuns, socialActions, wallets } from '../../db/schema.js';
import type { Job } from '../scheduler/runner.js';
import { reconcileGuild } from './reconcile.js';

const reconcileEveryMs = 86_400_000;

/**
 * Runs every tick; each guild with wallets or social action counts (a server may have counts and
 * no wallets) has its own daily marker, so only due guilds are fetched.
 */
export function createMemberReconcileJob(): Job {
  return {
    name: 'member-reconcile',
    everyMs: 0,
    async run(client: Client<true>, now: number): Promise<boolean> {
      const rows = container.db
        .selectDistinct({ id: wallets.guildId })
        .from(wallets)
        .union(container.db.selectDistinct({ id: socialActions.guildId }).from(socialActions))
        .all();
      let ok = true;
      for (const { id } of rows) {
        const guild = client.guilds.cache.get(id);
        if (!guild) continue;
        try {
          const name = `member-reconcile:${id}`;
          const last = container.db.select().from(jobRuns).where(eq(jobRuns.name, name)).get();
          if (last && now - last.lastRunAt < reconcileEveryMs) continue;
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
