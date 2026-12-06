import { Events, Listener } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import { onAntinukeGuildDelete } from '../features/antinuke/index.js';
import { guildCleanup, markGuildDeparted } from '../features/guilds/index.js';

/**
 * Marks a server the bot was removed from. discord.js emits this only for a real removal (or a
 * deleted server): an outage emits guildUnavailable instead. The data is deleted later, by the job.
 * A live removal restarts the grace period, over any stale mark the bot missed a return for.
 */
export class GuildLeaveListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GuildLeave', event: Events.GuildDelete });
  }

  public override run(guild: Guild) {
    try {
      markGuildDeparted(this.container.db, guild.id, Date.now(), { restart: true });
      const days = Math.round(guildCleanup.graceMs / 86_400_000);
      this.container.logger.info(
        `Removed from server ${guild.id}; its data is kept for ${days} days`,
      );
    } catch (error) {
      this.container.logger.error(`marking server ${guild.id} as left failed`, error);
    }
    onAntinukeGuildDelete(guild);
  }
}
