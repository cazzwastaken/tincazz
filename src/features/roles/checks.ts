import { PermissionFlagsBits } from 'discord.js';
import { type BotFacts, botCannotAssign, type RoleFacts } from '../settings/autorole.js';
import { memberRoleForbiddenPermissions } from '../settings/config.js';

/**
 * Who is asking. All three MUST come from guild-level data: the fetched member's
 * `member.permissions` and `member.roles.highest.position`, and `guild.ownerId`. Never use
 * `interaction.memberPermissions`: it includes channel overwrites, so an overwrite granting a
 * moderator permission in one channel would let the caller hand out a role granting it everywhere.
 */
export interface Caller {
  highest: number;
  isOwner: boolean;
  permissions: bigint;
}

export type RoleAction = 'always' | 'add' | 'remove' | 'add-all' | 'remove-all';

/** Why the bot can't hand this role out or take it away, or undefined when it can. */
export function assignProblem(role: RoleFacts, bot: BotFacts): string | undefined {
  if (role.id === role.guildId) return "`@everyone` can't be assigned.";
  return botCannotAssign(role, bot);
}

/** Why the caller can't do this with the role, or undefined when they can. */
export function roleActionProblem(input: {
  action: RoleAction;
  role: RoleFacts;
  bot: BotFacts;
  caller: Caller;
  isAlwaysRole: boolean;
  targetIsBot?: boolean;
}): string | undefined {
  const { action, role, bot, caller, isAlwaysRole, targetIsBot } = input;
  const botProblem = assignProblem(role, bot);
  if (botProblem) return botProblem;
  if (!caller.isOwner && role.position >= caller.highest) {
    return 'That role is at or above your highest role.';
  }

  const dangerous = role.permissions & memberRoleForbiddenPermissions;
  if (action === 'add' || action === 'remove') {
    const unrestricted =
      caller.isOwner || (caller.permissions & PermissionFlagsBits.Administrator) !== 0n;
    if (!unrestricted && (dangerous & ~caller.permissions) !== 0n) {
      return "That role grants moderator permissions you don't have.";
    }
  } else if (dangerous !== 0n) {
    return "That role has moderator permissions, so it can't be given to or taken from everyone.";
  }

  const undoesAlwaysRole = action === 'remove-all' || (action === 'remove' && targetIsBot !== true);
  if (isAlwaysRole && undoesAlwaysRole) {
    return 'That role is an always-role. Remove it with `/settings alwaysrole remove` first.';
  }
  return undefined;
}
