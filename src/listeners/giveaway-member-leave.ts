import { Events, Listener } from '@sapphire/framework';
import type { GuildMember, PartialGuildMember } from 'discord.js';
import { removeMemberEntries, requestGiveawayCardRefresh } from '../features/giveaways/store.js';

/** A member who leaves the server leaves its open giveaways too; their cards recount. */
export class GiveawayMemberLeaveListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.GuildMemberRemove });
  }

  public override run(member: GuildMember | PartialGuildMember) {
    try {
      const { db } = this.container;
      const guildId = member.guild.id;
      const now = Date.now();
      for (const id of removeMemberEntries(db, guildId, member.user.id)) {
        requestGiveawayCardRefresh(db, { guildId, id }, now);
      }
    } catch (error) {
      this.container.logger.error(`giveaway entry cleanup failed for ${member.user.id}`, error);
    }
  }
}
