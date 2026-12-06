import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { observeAntinukeProtection } from '../features/antinuke/index.js';

export class AntinukeMemberUpdateListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AntinukeMemberUpdate', event: Events.GuildMemberUpdate });
  }

  public override run(...[, member]: ClientEvents[Events.GuildMemberUpdate]) {
    if (member.id === this.container.client.user?.id) {
      observeAntinukeProtection(member.guild, member);
    }
  }
}
