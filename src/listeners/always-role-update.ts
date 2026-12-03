import { Events, Listener } from '@sapphire/framework';
import type { GuildMember, PartialGuildMember } from 'discord.js';
import { enforceAlwaysRoles } from '../features/roles/index.js';

export class AlwaysRoleUpdateListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AlwaysRoleUpdate', event: Events.GuildMemberUpdate });
  }

  public override async run(oldMember: GuildMember | PartialGuildMember, member: GuildMember) {
    try {
      const held = oldMember.partial ? [] : [...(oldMember.roles?.cache.keys() ?? [])];
      const removed = new Set(held.filter((id) => !member.roles.cache.has(id)));
      await enforceAlwaysRoles(member, { removed });
    } catch (error) {
      this.container.logger.error(`always-role update handling failed for ${member.id}`, error);
    }
  }
}
