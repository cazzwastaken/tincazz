import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { logMod } from '../logs/send.js';
import type { Job } from '../scheduler/runner.js';
import { isRunActive } from './bulk.js';
import { alwaysRoles } from './config.js';
import { enforceAlwaysRoles } from './enforce.js';
import { alwaysRoleGuildIds } from './store.js';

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
        const members = await guild.members.fetch();
        let changed = 0;
        let failed = 0;
        for (const member of members.values()) {
          const result = await enforceAlwaysRoles(member);
          changed += result.added.length;
          failed += result.failures.length;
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
