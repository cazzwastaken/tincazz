import { Events, Listener } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import { clearAntinukeProtection, seedAntinukeProtection } from '../features/antinuke/index.js';
import { markGuildPresent } from '../features/guilds/index.js';
import { scheduleWelcome } from '../features/setup/index.js';

/** Whether the server was marked as departed; undefined when that could not be cleared. */
function clear(listener: Listener, guild: Guild): boolean | undefined {
  try {
    return markGuildPresent(listener.container.db, guild.id);
  } catch (error) {
    listener.container.logger.error(`clearing the departure of server ${guild.id} failed`, error);
    return undefined;
  }
}

/**
 * Keeps a server's data when the bot is added back while running, and welcomes a new one.
 * discord.js emits guildCreate only for a server joined while the gateway is ready. A server added
 * back while its departure mark is kept (the 30 day grace period) is not welcomed again.
 */
export class GuildReturnListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GuildReturn', event: Events.GuildCreate });
  }

  public override run(guild: Guild) {
    const returned = clear(this, guild);
    seedAntinukeProtection(guild);
    if (returned === false) scheduleWelcome(guild);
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
