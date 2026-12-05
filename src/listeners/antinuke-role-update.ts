import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { observeAntinukeProtection } from '../features/antinuke/index.js';

export class AntinukeRoleUpdateListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AntinukeRoleUpdate', event: Events.GuildRoleUpdate });
  }

  public override run(...[, role]: ClientEvents[Events.GuildRoleUpdate]) {
    observeAntinukeProtection(role.guild);
  }
}
