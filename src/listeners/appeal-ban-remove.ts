import { Events, Listener } from '@sapphire/framework';
import type { GuildBan } from 'discord.js';
import { appealBanRemoved } from '../features/appeals/index.js';

/** An unban made in Discord (by hand or another bot) closes the user's open ban appeals. */
export class AppealBanRemoveListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AppealBanRemove', event: Events.GuildBanRemove });
  }

  public override run(ban: GuildBan) {
    appealBanRemoved(this.container.db, ban.guild, ban.user.id);
  }
}
