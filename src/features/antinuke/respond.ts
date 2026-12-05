import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  type Guild,
  type GuildMember,
  RESTJSONErrorCodes,
  type Role,
} from 'discord.js';
import { logMod } from '../logs/send.js';
import { antinukeAuditPrefix, antinukePermissions } from './config.js';
import {
  type NukeReport,
  nukeReportLines,
  permissionNames,
  type QuarantineOutcome,
  type RoleRef,
} from './report.js';
import { type AntinukeSettings, beginQuarantine, setQuarantineRoleStatus } from './store.js';
import type { NukeSummary } from './tracker.js';

declare module '@sapphire/pieces' {
  interface Container {
    /** `guildId:userId` of anti-nuke responses still running. */
    antinukeResponses?: Set<string>;
  }
}

const ref = (role: Role): RoleRef => ({ id: role.id, name: role.name });

/** Only a 4xx JSON answer proves Discord processed and refused a write. */
const refused = (error: unknown) =>
  error instanceof DiscordAPIError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408;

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

/**
 * Takes the actor's roles that carry moderator permissions, where the bot can: the quarantine and
 * every role it is about to remove are saved first, then each is removed once, one request per
 * role, and its outcome saved. An uncertain removal is never sent again.
 */
async function quarantine(guild: Guild, actorId: string, now: number): Promise<QuarantineOutcome> {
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
  const [member, bot] = await Promise.all([
    fetchMember(guild, actorId),
    fetchMember(guild, container.client.user?.id ?? ''),
  ]);
  const save = (roleIds: string[]) => {
    try {
      beginQuarantine(container.db, { guildId: guild.id, userId: actorId, roleIds, now });
      return true;
    } catch {
      container.logger.error(
        `Anti-nuke: could not save the quarantine of ${actorId} in ${guild.id}`,
      );
      return false;
    }
  };
  if (member === 'absent') return { ...outcome, member: 'absent' };
  if (member === 'unknown' || typeof bot === 'string') {
    // Still refuse their staff actions through the bot, though no role could be judged.
    outcome.saved = save([]);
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
  outcome.saved = save(removable.map(({ id }) => id));
  if (!outcome.saved) return outcome;

  const reason = `${antinukeAuditPrefix}: quarantined for mass destructive actions`;
  for (const role of removable) {
    let status: 'removed' | 'refused' | 'unknown';
    try {
      // One role per request: a role array would replace their roles with the cached ones.
      await guild.members.removeRole({ user: actorId, role: role.id, reason });
      status = 'removed';
    } catch (error) {
      status = refused(error) ? 'refused' : 'unknown';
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
 * Answers someone who passed the threshold: quarantines them (or only alerts, in alert mode), then
 * alerts the mod log and DMs the owner. The alert skips the mod log's rate budget. Never throws.
 */
export async function respondToNuke(
  guild: Guild,
  actorId: string,
  summary: NukeSummary,
  settings: AntinukeSettings,
  now = Date.now(),
): Promise<NukeReport | undefined> {
  container.antinukeResponses ??= new Set();
  const running = container.antinukeResponses;
  const key = `${guild.id}:${actorId}`;
  if (running.has(key)) return undefined;
  running.add(key);
  try {
    const everyone = guild.roles.everyone.permissions.bitfield & antinukePermissions;
    const report: NukeReport = {
      actorId,
      mode: settings.mode,
      summary,
      threshold: settings.threshold,
      windowSeconds: settings.windowSeconds,
      everyone: permissionNames(everyone),
      ...(settings.mode === 'quarantine'
        ? { quarantine: await quarantine(guild, actorId, now) }
        : {}),
    };
    container.logger.warn(`Anti-nuke: ${settings.mode} for ${actorId} in ${guild.id}`);
    await Promise.all([
      logMod(guild.id, { type: 'antinuke', report }, now),
      alertOwner(guild, report),
    ]);
    return report;
  } catch {
    container.logger.error(`Anti-nuke: could not respond to ${actorId} in ${guild.id}`);
    return undefined;
  } finally {
    running.delete(key);
  }
}
