import { Events, Listener } from '@sapphire/framework';
import type { GuildMember } from 'discord.js';
import { gateJoin, gateRoleBlocked } from '../features/gate/kick.js';
import { logMemberJoin } from '../features/moderation/join-log.js';
import { enforceAlwaysRoles } from '../features/roles/index.js';
import { assignAutoRoles } from '../features/settings/assign.js';
import { finishScreening, recordMemberJoin } from '../features/settings/screening.js';
import {
  clearGatePending,
  forgetScreening,
  rememberScreening,
} from '../features/settings/screening-store.js';

export class MemberJoinListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'MemberJoin', event: Events.GuildMemberAdd });
  }

  public override async run(member: GuildMember) {
    try {
      const joinedAt = member.joinedTimestamp;
      // The join gate kicks accounts that are too young before they get any role.
      const gate = await gateJoin(member);
      // A gate kick has a case card (or a place in the gate's summary) of its own.
      if (gate !== 'kicked') logMemberJoin(member);
      if (gate === 'kicked' || gate === 'stale' || gate === 'retry-check') return;
      // A newer membership can supersede this join while the gate is waiting.
      const current = member.guild.members.cache.get(member.id);
      if (!current || current.joinedTimestamp !== joinedAt) return;
      member = current;
      // An uncertain write needs a fresh observation of this same membership.
      if (gate === 'unconfirmed') {
        rememberScreening(member, true);
        return;
      }
      if (gate === undefined && gateRoleBlocked(member)) return;
      recordMemberJoin(member);
      if (gate !== undefined && joinedAt != null) {
        const hadGateHold = clearGatePending(member.guild.id, member.id, joinedAt);
        if (gateRoleBlocked(member)) return;
        if (hadGateHold) {
          await finishScreening(member, { applyAlways: true });
          return;
        }
      }
      // Members still in membership screening get their roles once they pass it.
      if (member.pending) rememberScreening(member);
      else {
        if (joinedAt != null) forgetScreening(member.guild.id, member.id, joinedAt);
        await assignAutoRoles(member);
        await enforceAlwaysRoles(member);
      }
    } catch (error) {
      this.container.logger.error(`member join handling failed for ${member.id}`, error);
    }
  }
}
