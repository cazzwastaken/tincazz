import type { Guild, GuildMember } from 'discord.js';
import { inviteUrl, missingBotPermissions, missingByArea } from '../install/permissions.js';

/** The bot's own permissions and role position in a server, read fresh for each card. */
export interface BotStanding {
  /** Server-level permissions; undefined when the bot's member could not be read. */
  permissions?: { has(bit: bigint): boolean };
  /** Every role the bot could give sits above its highest role, as right after an invite. */
  roleAtBottom: boolean;
}

export function botStanding(
  guild: Pick<Guild, 'id' | 'roles'>,
  me: GuildMember | null | undefined,
): BotStanding {
  if (!me) return { roleAtBottom: false };
  const highest = me.roles.highest.position;
  let givable = false;
  for (const role of guild.roles.cache.values()) {
    if (role.id === guild.id || role.managed) continue;
    if (role.position < highest) return { permissions: me.permissions, roleAtBottom: false };
    givable = true;
  }
  return { permissions: me.permissions, roleAtBottom: givable };
}

/** Whether anything about the bot's own role keeps features from working. */
export const standingHasProblem = ({ permissions, roleAtBottom }: BotStanding) =>
  !permissions || roleAtBottom || missingBotPermissions(permissions).length > 0;

/**
 * What the bot lacks, grouped by the features it blocks, and where its role must sit: the top of
 * the first setup page and the welcome card.
 */
export function permissionLines(
  { permissions, roleAtBottom }: BotStanding,
  applicationId: string,
): string[] {
  if (!permissions) return ["⚠️ I couldn't read my own permissions in this server."];
  const missing = missingBotPermissions(permissions);
  const lines =
    missing.length === 0
      ? ['**Bot permissions:** I have every permission Tincazz uses.']
      : [
          "**Bot permissions:** some are missing, so these can't fully work:",
          ...missingByArea(missing).map(
            ({ label, names }) => `⚠️ **${label}:** ${names.join(', ')}`,
          ),
          `-# Grant them to my role in **Server Settings > Roles**, or open [my invite link](${inviteUrl(applicationId)}) again to update my role. Untick any you won't use.`,
        ];
  lines.push(
    roleAtBottom
      ? "⚠️ My role is at the bottom of your role list, so I can't give or remove any role yet: drag it above the roles I should manage in **Server Settings > Roles**."
      : '-# I only give or remove roles below my own: keep it above auto-roles, always-roles, the jackpot and verification roles, roles you change with `/role`, and staff roles anti-nuke may quarantine.',
  );
  return lines;
}
