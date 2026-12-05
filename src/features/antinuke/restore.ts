import { container } from '@sapphire/framework';
import { DiscordAPIError, type Guild, type GuildMember, RESTJSONErrorCodes } from 'discord.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { assignProblem } from '../roles/checks.js';
import { roleFacts } from '../settings/autorole.js';
import { antinukeRestoreReason } from './config.js';
import { nukeTracker } from './detect.js';
import { lockAntinukeRoles } from './role-lock.js';
import { endQuarantine, isQuarantined, quarantineRoles } from './store.js';
import { forgetNukeActor } from './tracker.js';

export interface RestoreResult {
  /** False when the member has left: the quarantine ends, with nothing to give back. */
  inServer: boolean;
  added: string[];
  held: string[];
  /** Roles not given back, and why. */
  skipped: { id: string; why: string }[];
}

/**
 * Ends a quarantine and gives back what it removed (or may have removed): only roles that still
 * exist, that the member no longer holds and that the bot can assign, one request each, never
 * retried. A second restore or an active quarantine stops this one before it reads Discord.
 */
export async function restoreQuarantine(
  guild: Guild,
  userId: string,
  bot: GuildMember,
): Promise<RestoreResult | 'none' | 'unknown' | 'busy'> {
  const unlock = lockAntinukeRoles(guild.id, userId, 'restore');
  if (!unlock) return 'busy';
  try {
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
    const result: RestoreResult = {
      inServer: member !== undefined,
      added: [],
      held: [],
      skipped: [],
    };
    for (const { roleId, status } of quarantineRoles(db, guild.id, userId)) {
      if (status === 'refused') continue;
      const role = guild.roles.cache.get(roleId);
      if (!role || !member) {
        result.skipped.push({ id: roleId, why: role ? 'not in the server' : 'role deleted' });
        continue;
      }
      if (member.roles.cache.has(roleId)) {
        result.held.push(roleId);
        continue;
      }
      // The prior write may have yielded to a gateway update changing what the bot can give.
      const me = guild.members.me ?? bot;
      const problem = assignProblem(roleFacts(role), {
        highest: me.roles.highest.position,
        canManageRoles: me.permissions.has('ManageRoles'),
      });
      if (problem) {
        result.skipped.push({ id: roleId, why: problem });
        continue;
      }
      try {
        await guild.members.addRole({
          user: userId,
          role: roleId,
          reason: antinukeRestoreReason,
        });
        result.added.push(roleId);
      } catch (error) {
        result.skipped.push({
          id: roleId,
          why:
            classifyDiscordError(error) === 'refused'
              ? 'Discord refused it'
              : "Discord didn't confirm it; check their roles",
        });
      }
    }
    endQuarantine(db, guild.id, userId);
    forgetNukeActor(nukeTracker(), guild.id, userId);
    return result;
  } finally {
    unlock();
  }
}
