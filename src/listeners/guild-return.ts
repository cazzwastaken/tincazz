import { Events, Listener } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import { clearAntinukeProtection, seedAntinukeProtection } from '../features/antinuke/index.js';
import { markGuildPresent } from '../features/guilds/index.js';

function clear(listener: Listener, guild: Guild): void {
  try {
    markGuildPresent(listener.container.db, guild.id);
  } catch (error) {
    listener.container.logger.error(`clearing the departure of server ${guild.id} failed`, error);
  }
}

/** Keeps a server's data when the bot is added back while running. */
export class GuildReturnListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GuildReturn', event: Events.GuildCreate });
  }

  public override run(guild: Guild) {
    clear(this, guild);
    seedAntinukeProtection(guild);
  }
}

/**
 * A server added while the bot was offline (or during a new gateway session) arrives in READY and
 * then emits guildAvailable, not guildCreate: clear its mark here too.
 */
export class GuildAvailableListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GuildAvailableReturn', event: Events.GuildAvailable });
  }

  public override run(guild: Guild) {
    clear(this, guild);
    seedAntinukeProtection(guild);
  }
}

/** A temporary outage neither reports a removal nor compares caches across the outage. */
export class GuildUnavailableListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GuildUnavailableAntinuke', event: Events.GuildUnavailable });
  }

  public override run(guild: Guild) {
    clearAntinukeProtection(guild.id);
  }
}
