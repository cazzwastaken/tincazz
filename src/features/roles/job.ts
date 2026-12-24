import { setImmediate as nextTurn } from 'node:timers/promises';
import { container } from '@sapphire/framework';
import type { Client, Guild, GuildMember } from 'discord.js';
import { logMod } from '../logs/send.js';
import type { Job } from '../scheduler/runner.js';
import { isRunActive } from './bulk.js';
import { alwaysRoles } from './config.js';
import { enforceAlwaysRoles, isEligible } from './enforce.js';
import { alwaysRoleGuildIds, alwaysRoleIds } from './store.js';

/**
 * Every member of the server, a page at a time over REST, out of the member cache: fetching the
 * whole roster over the gateway would keep every member in memory until the next restart.
 * discord.js still remembers the (smaller) user of each listed member. Pages are requested one
 * after another, as the route is rate limited per server.
 */
async function* memberPages(guild: Guild): AsyncGenerator<GuildMember[]> {
  const limit = alwaysRoles.jobPageSize;
  let after = 0n;
  for (;;) {
    const page = await guild.members.list({ limit, after: after.toString(), cache: false });
    yield [...page.values()];
    if (page.size < limit) return;
    const cursor = after;
    for (const id of page.keys()) {
      const value = BigInt(id);
      if (value > after) after = value;
    }
    if (after === cursor) throw new Error('Discord returned a member page without advancing');
  }
}

/** Gives members the always-roles they missed, for example while the bot was offline. */
export const alwaysRoleJob: Job = {
  name: 'always-roles',
  everyMs: alwaysRoles.jobEveryMs,
  async run(client: Client<true>): Promise<boolean> {
    let ok = true;
    for (const guildId of alwaysRoleGuildIds(container.db)) {
      const guild = client.guilds.cache.get(guildId);
      if (!guild || isRunActive(guildId)) continue;
      try {
        let changed = 0;
        let failed = 0;
        for await (const page of memberPages(guild)) {
          // Read per page, not per member: nearly everyone already holds every role, and for them
          // this check is all there is to do. `enforceAlwaysRoles` reads the settings again
          // itself, so a role removed from them meanwhile is still not handed out.
          const roleIds = alwaysRoleIds(container.db, guildId);
          for (const member of page) {
            if (!isEligible(member)) continue;
            const held = member.roles.cache;
            if (roleIds.every((roleId) => held.has(roleId))) continue;
            const result = await enforceAlwaysRoles(member);
            changed += result.added.length;
            failed += result.failures.length;
          }
          // A large server is many pages: let gateway events and interactions run in between.
          await nextTurn();
        }
        // Failures alone are logged per member by `alwaysrole_failed`.
        if (changed > 0) {
          void logMod(guildId, { type: 'alwaysrole_swept', changed, failed });
        }
      } catch (error) {
        container.logger.warn(`always-roles: guild ${guildId} failed`, error);
        ok = false;
      }
    }
    return ok;
  },
};
