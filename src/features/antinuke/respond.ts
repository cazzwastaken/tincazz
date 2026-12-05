import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  type Guild,
  type GuildMember,
  RESTJSONErrorCodes,
  type Role,
} from 'discord.js';
import { logMod } from '../logs/send.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { antinukeAuditPrefix, antinukePermissions } from './config.js';
import {
  type NukeReport,
  nukeReportLines,
  permissionNames,
  type QuarantineOutcome,
  type RoleRef,
} from './report.js';
import { lockAntinukeRoles } from './role-lock.js';
import {
  type AntinukeSettings,
  antinukeSettings,
  beginQuarantine,
  discardUnsentQuarantineRoles,
  isTrusted,
  quarantineRoles,
  setQuarantineRoleStatus,
} from './store.js';
import type { NukeSummary } from './tracker.js';

const ref = (role: Role): RoleRef => ({ id: role.id, name: role.name });

async function fetchMember(
  guild: Guild,
  userId: string,
): Promise<GuildMember | 'absent' | 'unknown'> {
  try {
    return await guild.members.fetch({ user: userId, force: true });
  } catch (error) {
    return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember
      ? 'absent'
      : 'unknown';
  }
}

type AlertReason = NonNullable<NukeReport['alertReason']>;

function quarantineExemption(guild: Guild, actorId: string): 'owner' | 'trusted' | undefined {
  if (actorId === guild.ownerId) return 'owner';
  if (isTrusted(container.db, guild.id, actorId)) return 'trusted';
  return undefined;
}

function quarantineInterruption(guild: Guild, actorId: string): QuarantineOutcome['interrupted'] {
  const exempt = quarantineExemption(guild, actorId);
  if (exempt) return exempt;
  const settings = antinukeSettings(container.db, guild.id);
  if (!settings.enabled || settings.mode !== 'quarantine') return 'settings-changed';
  return undefined;
}

/**
 * Takes the actor's roles that carry moderator permissions, where the bot can: the quarantine and
 * every role it is about to remove are saved first, then each is removed once, one request per
 * role, and its outcome saved. An uncertain removal is never sent again.
 */
async function quarantine(
  guild: Guild,
  actorId: string,
  now: number,
): Promise<QuarantineOutcome | AlertReason> {
  const [member, bot] = await Promise.all([
    fetchMember(guild, actorId),
    fetchMember(guild, container.client.user?.id ?? ''),
  ]);
  // Trust, ownership or protection mode can change while the member reads are in flight.
  const interrupted = quarantineInterruption(guild, actorId);
  if (interrupted) return interrupted;

  const outcome: QuarantineOutcome = {
    member: 'found',
    saved: false,
    removed: [],
    refused: [],
    uncertain: [],
    managed: [],
    above: [],
    noManageRoles: [],
  };
  const save = (roleIds: string[]) => {
    try {
      const previous = roleIds.length ? quarantineRoles(container.db, guild.id, actorId) : [];
      beginQuarantine(container.db, { guildId: guild.id, userId: actorId, roleIds, now });
      return previous;
    } catch {
      container.logger.error(
        `Anti-nuke: could not save the quarantine of ${actorId} in ${guild.id}`,
      );
      return undefined;
    }
  };
  if (member === 'absent') return { ...outcome, member: 'absent' };
  if (member === 'unknown' || typeof bot === 'string') {
    // Still refuse their staff actions through the bot, though no role could be judged.
    outcome.saved = save([]) !== undefined;
    return { ...outcome, member: 'unknown' };
  }

  const canManageRoles = bot.permissions.has('ManageRoles');
  const removable: Role[] = [];
  for (const role of member.roles.cache.values()) {
    if (role.id === guild.id || (role.permissions.bitfield & antinukePermissions) === 0n) continue;
    if (role.managed) outcome.managed.push(ref(role));
    else if (role.comparePositionTo(bot.roles.highest) >= 0) outcome.above.push(ref(role));
    else if (!canManageRoles) outcome.noManageRoles.push(ref(role));
    else removable.push(role);
  }
  const roleIds = removable.map(({ id }) => id);
  const previous = save(roleIds);
  if (!previous) return outcome;
  outcome.saved = true;

  const reason = `${antinukeAuditPrefix}: quarantined for mass destructive actions`;
  for (const [index, role] of removable.entries()) {
    // The first removal starts without yielding since the checks above. Later ones may not.
    const interrupted = index > 0 ? quarantineInterruption(guild, actorId) : undefined;
    if (interrupted) {
      outcome.interrupted = interrupted;
      try {
        discardUnsentQuarantineRoles(container.db, {
          guildId: guild.id,
          userId: actorId,
          roleIds: roleIds.slice(index),
          now,
          previous,
        });
      } catch {
        container.logger.error(
          `Anti-nuke: could not clear unsent role removals for ${actorId} in ${guild.id}`,
        );
      }
      break;
    }
    let status: 'removed' | 'refused' | 'unknown';
    try {
      // One role per request: a role array would replace their roles with the cached ones.
      await guild.members.removeRole({ user: actorId, role: role.id, reason });
      status = 'removed';
    } catch (error) {
      status = classifyDiscordError(error) === 'refused' ? 'refused' : 'unknown';
    }
    outcome[status === 'unknown' ? 'uncertain' : status].push(ref(role));
    try {
      setQuarantineRoleStatus(
        container.db,
        { guildId: guild.id, userId: actorId, roleId: role.id },
        status,
      );
    } catch {
      // The row stays pending, which restore and the role guards treat like an uncertain removal.
      container.logger.error(
        `Anti-nuke: could not save a role outcome for ${actorId} in ${guild.id}`,
      );
    }
  }
  return outcome;
}

/** The owner's DM: the alert with role names, since role mentions don't resolve in DMs. */
function ownerDm(guild: Guild, report: NukeReport): string {
  const title = report.quarantine
    ? `**Anti-nuke quarantined someone in ${guild.name}.**`
    : `**Anti-nuke alert in ${guild.name}.**`;
  const text = [title, ...nukeReportLines(report, 'dm')].join('\n');
  return text.length <= 2000 ? text : `${text.slice(0, 1999)}…`;
}

async function alertOwner(guild: Guild, report: NukeReport) {
  try {
    const owner = await guild.fetchOwner({ force: true });
    await owner.send({ content: ownerDm(guild, report), allowedMentions: { parse: [] } });
  } catch {
    // The error can carry the DM text.
    container.logger.warn(`Anti-nuke: could not DM the owner of ${guild.id}`);
  }
}

/**
 * Answers someone who passed the threshold: quarantines them when allowed, then alerts the mod
 * log and DMs the owner. The alert skips the mod log's rate budget. Never throws.
 */
export async function respondToNuke(
  guild: Guild,
  actorId: string,
  summary: NukeSummary,
  settings: AntinukeSettings,
  now = Date.now(),
): Promise<NukeReport | undefined> {
  if (actorId === container.client.user?.id) return undefined;
  try {
    const everyone = guild.roles.everyone.permissions.bitfield & antinukePermissions;
    let outcome: QuarantineOutcome | AlertReason =
      quarantineExemption(guild, actorId) ?? 'alert-mode';
    if (settings.mode === 'quarantine' && outcome === 'alert-mode') {
      const unlock = lockAntinukeRoles(guild.id, actorId, 'quarantine');
      if (unlock) {
        try {
          outcome = await quarantine(guild, actorId, now);
        } finally {
          unlock();
        }
      } else {
        outcome = 'role-write-busy';
      }
    }
    const report: NukeReport = {
      actorId,
      summary,
      threshold: settings.threshold,
      windowSeconds: settings.windowSeconds,
      everyone: permissionNames(everyone),
      ...(typeof outcome === 'string' ? { alertReason: outcome } : { quarantine: outcome }),
    };
    container.logger.warn(
      `Anti-nuke: ${typeof outcome === 'string' ? `alert (${outcome})` : 'quarantine'} for ${actorId} in ${guild.id}`,
    );
    await Promise.all([
      logMod(guild.id, { type: 'antinuke', report }, now),
      alertOwner(guild, report),
    ]);
    return report;
  } catch {
    container.logger.error(`Anti-nuke: could not respond to ${actorId} in ${guild.id}`);
    return undefined;
  }
}
