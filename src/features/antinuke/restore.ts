import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type Role,
  Routes,
} from 'discord.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { withModerationDispatch } from '../moderation/rest.js';
import { assignProblem } from '../roles/checks.js';
import { roleFacts } from '../settings/autorole.js';
import { antinukeRestoreReason } from './config.js';
import { nukeTracker } from './detect.js';
import { lockAntinukeRoles } from './role-lock.js';
import {
  endQuarantine,
  heldBackFromOthers,
  heldBackRoleIds,
  isQuarantined,
  quarantineRoles,
  setQuarantineRoleStatus,
} from './store.js';
import { forgetNukeActor } from './tracker.js';

export interface RestoreResult {
  /** False when the member has left: the quarantine ends, with nothing to give back. */
  inServer: boolean;
  added: string[];
  held: string[];
  /** Roles not given back, and why. */
  skipped: { id: string; why: string }[];
  /**
   * The quarantine stays: a self-restore stopped partway, or ending it would forget a role they
   * need to try again.
   */
  kept?: 'stopped' | 'retry';
}

const { Administrator } = PermissionFlagsBits;

/** Whether the member is an administrator holding the server's highest role. */
export function isHighestRoleAdmin(guild: Guild, member: GuildMember): boolean {
  const { highest, everyone } = guild.roles;
  return (
    highest.id !== everyone.id &&
    member.roles.highest.id === highest.id &&
    member.permissions.has(Administrator)
  );
}

/**
 * Roles above the caller that outrank nobody: managed ones (a bot's own) and, once every member is
 * cached, ones only bots hold, such as a "Bots" role. A role another quarantine took still belongs
 * to that person, and one nobody holds still counts: the owner may just have taken it from them.
 */
function outranksNobody(guild: Guild, userId: string): (role: Role) => boolean {
  if (guild.members.cache.size < guild.memberCount) return (role) => role.managed;
  const people = heldBackFromOthers(container.db, guild.id, userId);
  const bots = new Set<string>();
  for (const member of guild.members.cache.values()) {
    const holders = member.user.bot ? bots : people;
    for (const id of member.roles.cache.keys()) holders.add(id);
  }
  return ({ id, managed }) => managed || (bots.has(id) && !people.has(id));
}

/** Whether these roles make their holder the highest administrator among people. */
function isTopAdmin(guild: Guild, userId: string, roles: Map<string, Role>, admin: boolean) {
  if (!admin && ![...roles.values()].some((role) => role.permissions.has(Administrator))) {
    return false;
  }
  let own: Role | undefined;
  for (const role of roles.values()) {
    if (role.managed || role.id === guild.id) continue;
    if (!own || role.comparePositionTo(own) > 0) own = role;
  }
  if (!own) return false;
  const ignored = outranksNobody(guild, userId);
  for (const role of guild.roles.cache.values()) {
    if (role.comparePositionTo(own) > 0 && !ignored(role)) return false;
  }
  return true;
}

/**
 * Whether someone may end their own quarantine: the owner, or the highest administrator counting
 * the roles the quarantine took from them. Roles taken before they last joined don't count:
 * leaving gave those up, so a removed administrator can't rejoin and reclaim them. Reads the
 * cache, so refresh the member first.
 */
export function canRestoreSelf(guild: Guild, userId: string): boolean {
  if (guild.ownerId === userId) return true;
  const member = guild.members.cache.get(userId);
  if (!member) return false;
  if (isHighestRoleAdmin(guild, member)) return true;
  const roles = new Map(member.roles.cache);
  if (member.joinedTimestamp !== null) {
    for (const id of heldBackRoleIds(container.db, guild.id, userId, member.joinedTimestamp)) {
      const role = guild.roles.cache.get(id);
      if (role) roles.set(id, role);
    }
  }
  return isTopAdmin(guild, userId, roles, member.permissions.has(Administrator));
}

/**
 * Ends a quarantine and gives back what it removed (or may have removed): only roles that still
 * exist, that the member no longer holds and that the bot can assign, one request each, never
 * retried. If ownership changes in flight, an authorized staff member can finish it later.
 *
 * With `self`, the member is ending their own: `canRestoreSelf` is checked again after their roles
 * are read and before each write, and the quarantine stays if a role that could not be given back,
 * but might be later, is what makes them the highest administrator. Roles given back before it
 * stopped are no longer held back, so another quarantine can take them again.
 */
export async function restoreQuarantine(
  guild: Guild,
  userId: string,
  { self = false }: { self?: boolean } = {},
): Promise<RestoreResult | 'none' | 'unknown' | 'busy' | 'owner-changed' | 'access-lost'> {
  const ownerId = guild.ownerId;
  const unlock = lockAntinukeRoles(guild.id, userId, 'restore');
  if (!unlock) return 'busy';
  try {
    const stopped = () => {
      if (guild.ownerId !== ownerId) return 'owner-changed';
      return self && !canRestoreSelf(guild, userId) ? 'access-lost' : undefined;
    };
    const release = (roleIds: string[]) => {
      for (const roleId of roleIds) {
        setQuarantineRoleStatus(db, { guildId: guild.id, userId, roleId }, 'refused');
      }
    };
    const { db } = container;
    if (!isQuarantined(db, guild.id, userId)) return 'none';
    let inServer: boolean;
    try {
      await guild.members.fetch({ user: userId, force: true });
      inServer = guild.members.cache.has(userId);
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember)) {
        return 'unknown';
      }
      inServer = false;
    }
    const stoppedAfterRead = stopped();
    if (stoppedAfterRead) return stoppedAfterRead;
    const result: RestoreResult = {
      inServer,
      added: [],
      held: [],
      skipped: [],
    };
    const halt = (reason: 'owner-changed' | 'access-lost') => {
      release(result.added);
      return self && result.added.length ? { ...result, kept: 'stopped' as const } : reason;
    };
    /** Skipped roles another try might give back. */
    let retryable = false;
    for (const { roleId, status } of quarantineRoles(db, guild.id, userId)) {
      if (status === 'pending') {
        result.skipped.push({ id: roleId, why: "the old quarantine didn't record an attempt" });
        continue;
      }
      if (status !== 'attempted' && status !== 'removed' && status !== 'unknown') continue;
      const member = inServer ? guild.members.cache.get(userId) : undefined;
      const role = guild.roles.cache.get(roleId);
      if (!role || !member) {
        result.skipped.push({ id: roleId, why: role ? 'not in the server' : 'role deleted' });
        continue;
      }
      if (member.roles.cache.has(roleId)) {
        result.held.push(roleId);
        continue;
      }
      const grantProblem = () => {
        const current = guild.roles.cache.get(roleId);
        const me = guild.members.me;
        if (!current) return 'role deleted';
        if (!guild.members.cache.has(userId)) return 'not in the server';
        if (!me || !guild.available) return "I couldn't check my permissions in this server";
        return assignProblem(roleFacts(current), {
          highest: me.roles.highest.position,
          canManageRoles: me.permissions.has('ManageRoles'),
        });
      };
      let problem = grantProblem();
      if (problem) {
        retryable ||= guild.roles.cache.has(roleId);
        result.skipped.push({ id: roleId, why: problem });
        continue;
      }
      const route = Routes.guildMemberRole(guild.id, userId, roleId);
      let stop: ReturnType<typeof stopped>;
      let held = false;
      try {
        await withModerationDispatch(
          {
            allow(url, method) {
              stop = stopped();
              if (stop || method !== 'PUT' || !url.endsWith(route)) return false;
              held = guild.members.cache.get(userId)?.roles.cache.has(roleId) ?? false;
              problem = grantProblem();
              return !held && !problem;
            },
            retryRateLimit: false,
          },
          () =>
            guild.members.addRole({ user: userId, role: roleId, reason: antinukeRestoreReason }),
        );
        result.added.push(roleId);
      } catch (error) {
        stop ??= stopped();
        if (stop) return halt(stop);
        if (held) {
          result.held.push(roleId);
          continue;
        }
        retryable ||= guild.roles.cache.has(roleId);
        result.skipped.push({
          id: roleId,
          why:
            problem ??
            (classifyDiscordError(error) === 'refused'
              ? 'Discord refused it'
              : "Discord didn't confirm it; check their roles"),
        });
      }
      stop = stopped();
      if (stop) return halt(stop);
    }
    const member = guild.members.cache.get(userId);
    if (self && retryable && guild.ownerId !== userId && member) {
      // The cache may not have the roles just given back yet.
      const roles = new Map(member.roles.cache);
      for (const id of result.added) {
        const role = guild.roles.cache.get(id);
        if (role) roles.set(id, role);
      }
      if (!isTopAdmin(guild, userId, roles, member.permissions.has(Administrator))) {
        release(result.added);
        return { ...result, kept: 'retry' };
      }
    }
    endQuarantine(db, guild.id, userId);
    forgetNukeActor(nukeTracker(), guild.id, userId);
    return result;
  } finally {
    unlock();
  }
}
