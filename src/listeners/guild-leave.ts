import { Events, Listener } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import { markGuildDeparted } from '../features/guilds/index.js';

/**
 * Marks a server the bot was removed from. discord.js emits this only for a real removal (or a
 * deleted server): an outage emits guildUnavailable instead. The data is deleted later, by the job.
 */
export class GuildLeaveListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GuildLeave', event: Events.GuildDelete });
  }

  public override run(guild: Guild) {
    try {
      markGuildDeparted(this.container.db, guild.id, Date.now());
      this.container.logger.info(`Removed from server ${guild.id}; its data is kept for 30 days`);
    } catch (error) {
      this.container.logger.error(`marking server ${guild.id} as left failed`, error);
    }
  }
}
