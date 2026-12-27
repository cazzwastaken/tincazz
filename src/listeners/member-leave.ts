import { Events, Listener } from '@sapphire/framework';
import type { GuildMember, PartialGuildMember } from 'discord.js';
import { logEconomy } from '../features/logs/send.js';
import { members } from '../features/members/config.js';
import { markDeparted } from '../features/members/departures.js';
import { logMemberLeave } from '../features/moderation/join-log.js';
import { forgetScreening } from '../features/settings/screening-store.js';
import { endPurchasesOf } from '../features/shop/index.js';
import { ticketOpenerLeft } from '../features/tickets/index.js';

export class MemberLeaveListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'MemberLeave', event: Events.GuildMemberRemove });
  }

  public override run(member: GuildMember | PartialGuildMember) {
    logMemberLeave(member);
    try {
      forgetScreening(member.guild.id, member.user.id, member.joinedTimestamp ?? undefined);
      if (member.user.bot) return;
      void ticketOpenerLeft(this.container.db, member.guild, member.user.id);
      const now = Date.now();
      // Leaving took their roles: bought ones end without a refund, and don't come back.
      endPurchasesOf(this.container.db, { guildId: member.guild.id, userId: member.user.id }, now);
      const wallet = markDeparted(this.container.db, member.guild.id, member.user.id, now);
      if (wallet) {
        void logEconomy(member.guild.id, {
          type: 'member_departed',
          userId: member.user.id,
          balance: wallet.balance,
          purgeAt: now + members.graceMs,
        });
      }
    } catch (error) {
      this.container.logger.error(`member leave handling failed for ${member.user.id}`, error);
    }
  }
}
