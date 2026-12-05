import { container } from '@sapphire/framework';
import { DiscordAPIError, type Guild, type GuildMember, RESTJSONErrorCodes } from 'discord.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { assignProblem } from '../roles/checks.js';
import { roleFacts } from '../settings/autorole.js';
import { antinukeAuditPrefix } from './config.js';
import { nukeTracker } from './detect.js';
import type { RoleRef } from './report.js';
import { endQuarantine, isQuarantined, quarantineRoles } from './store.js';
import { forgetNukeActor } from './tracker.js';

export interface RestoreResult {
  /** False when the member has left: the quarantine ends, with nothing to give back. */
  inServer: boolean;
  added: RoleRef[];
  /** Roles not given back, and why. */
  skipped: { role: RoleRef; why: string }[];
}

/**
 * Ends a quarantine and gives back what it removed (or may have removed): only roles that still
 * exist, that the member no longer holds and that the bot can assign, one request each, never
 * retried. Returns `none` without a quarantine, `unknown` when the member can't be read (nothing
 * changes then).
 */
export async function restoreQuarantine(
  guild: Guild,
  userId: string,
  bot: GuildMember,
): Promise<RestoreResult | 'none' | 'unknown'> {
  const { db } = container;
  if (!isQuarantined(db, guild.id, userId)) return 'none';
  let member: GuildMember | undefined;
  try {
    member = await guild.members.fetch({ user: userId, force: true });
  } catch (error) {
    if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember)) {
      return 'unknown';
    }
  }
  const result: RestoreResult = { inServer: member !== undefined, added: [], skipped: [] };
  if (member) {
    const facts = {
      highest: bot.roles.highest.position,
      canManageRoles: bot.permissions.has('ManageRoles'),
    };
    const rows = quarantineRoles(db, guild.id, userId).filter(({ status }) => status !== 'refused');
    for (const { roleId } of rows) {
      const role = guild.roles.cache.get(roleId);
      const ref = { id: roleId, name: role?.name ?? roleId };
      if (!role) {
        result.skipped.push({ role: ref, why: 'deleted' });
        continue;
      }
      if (member.roles.cache.has(roleId)) continue;
      const problem = assignProblem(roleFacts(role), facts);
      if (problem) {
        result.skipped.push({ role: ref, why: problem });
        continue;
      }
      try {
        await guild.members.addRole({
          user: userId,
          role: roleId,
          reason: `${antinukeAuditPrefix}: restored by the owner`,
        });
        result.added.push(ref);
      } catch (error) {
        result.skipped.push({
          role: ref,
          why:
            classifyDiscordError(error) === 'refused'
              ? 'Discord refused it'
              : "Discord didn't confirm it; check their roles",
        });
      }
    }
  }
  endQuarantine(db, guild.id, userId);
  forgetNukeActor(nukeTracker(), guild.id, userId);
  return result;
}
