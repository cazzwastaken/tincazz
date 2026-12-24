import { Events, Listener } from '@sapphire/framework';
import type { Role } from 'discord.js';
import { observeAntinukeProtection } from '../features/antinuke/index.js';
import {
  type DeletedRole,
  roleCleanups,
  sendCleanupNotices,
} from '../features/settings/cleanup.js';

/** Clears a deleted role from every setting that named it (`features/settings/cleanup.ts`). */
export class RoleDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'RoleDelete', event: Events.GuildRoleDelete });
  }

  public override run(role: Role) {
    observeAntinukeProtection(role.guild);
    try {
      const { db } = this.container;
      const deleted: DeletedRole = { id: role.id, guildId: role.guild.id };
      for (const cleanup of roleCleanups) {
        const notices = cleanup.run(db, deleted, Date.now());
        sendCleanupNotices(db, this.container.logger, role.id, notices);
      }
    } catch (error) {
      this.container.logger.error(`role delete cleanup failed for ${role.id}`, error);
    }
  }
}
