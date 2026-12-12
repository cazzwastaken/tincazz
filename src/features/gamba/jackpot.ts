import { container } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import { moderatorPermissionProblem, roleFacts } from '../settings/autorole.js';

export interface JackpotMember {
  roles: { add(roleId: string, reason?: string): Promise<unknown> };
  /** A real member's server, used to check the role again when it is awarded. */
  guild?: Pick<Guild, 'roles'>;
}

/** Gives the guild's jackpot role to the winner. Never throws: a failure is logged and returns false. */
export async function assignJackpotRole(
  member: JackpotMember | null | undefined,
  userId: string,
  roleId: string,
): Promise<boolean> {
  try {
    if (!member) {
      throw new Error('member not cached');
    }
    // The role may have gained a moderator permission since `/settings jackpot set` checked it.
    const role = member.guild?.roles.cache.get(roleId);
    if (member.guild && (!role || moderatorPermissionProblem(roleFacts(role)))) {
      throw new Error('the role is gone or now has moderator permissions');
    }
    await member.roles.add(roleId, 'gamba jackpot');
    return true;
  } catch (error) {
    container.logger.warn(
      `gamba: could not assign jackpot role to ${userId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }
}
