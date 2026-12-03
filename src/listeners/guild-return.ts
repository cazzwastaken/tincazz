import { Events, Listener } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import { markGuildPresent } from '../features/guilds/index.js';

/**
 * Keeps a server's data when the bot is added back. A server added while the bot was offline
 * arrives in READY instead (no guildCreate); the cleanup job clears its mark from the cache.
 */
export class GuildReturnListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GuildReturn', event: Events.GuildCreate });
  }

  public override run(guild: Guild) {
    try {
      markGuildPresent(this.container.db, guild.id);
    } catch (error) {
      this.container.logger.error(`clearing the departure of server ${guild.id} failed`, error);
    }
  }
}
