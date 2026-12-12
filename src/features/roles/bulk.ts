import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, Routes } from 'discord.js';
import { isQuarantined } from '../antinuke/store.js';
import { logMod } from '../logs/send.js';
import { ModerationDispatchRefused, withModerationDispatch } from '../moderation/rest.js';
import { botFacts, moderatorPermissionProblem, roleFacts } from '../settings/autorole.js';
import { assignProblem } from './checks.js';
import type { RoleTarget } from './config.js';
import { alwaysRoleGrantBlocked, isEligible } from './enforce.js';
import { alwaysRoleIds } from './store.js';

export interface BulkRun {
  guild: Guild;
  roleId: string;
  action: 'add' | 'remove';
  target: RoleTarget;
  actorId?: string;
  /** Applies a new always-role to existing members: eligible members only. */
  retro: boolean;
}

/** The last queued run per guild. A guild is listed while a run is active or waiting. */
const runs = new Map<string, Promise<void>>();
/** `guild:role` of the retro runs queued and not yet started. */
const waitingRetro = new Set<string>();

/** Checked before every change: the role and settings can change while a run is going. */
function stopReason({ guild, roleId, action, retro, actorId }: BulkRun): string | undefined {
  // A staff run acts for its starter: anti-nuke quarantine refuses their actions through the bot.
  if (!retro && actorId !== undefined && isQuarantined(container.db, guild.id, actorId)) {
    return 'started by a member anti-nuke quarantined';
  }
  const role = guild.roles.cache.get(roleId);
  if (!role) return 'role no longer exists';
  const facts = roleFacts(role);
  const problem = assignProblem(facts, botFacts(guild));
  if (problem) return problem;
  if (moderatorPermissionProblem(facts)) return 'role has moderator permissions';
  const always = alwaysRoleIds(container.db, guild.id).includes(roleId);
  if (action === 'remove' && always) return 'role is now an always-role';
  if (retro && !always) return 'role is no longer an always-role';
  return undefined;
}

function isTargeted(member: GuildMember, { target, retro }: BulkRun): boolean {
  if (retro && !isEligible(member)) return false;
  return target === 'both' || member.user.bot === (target === 'bots');
}

async function execute(run: BulkRun): Promise<void> {
  const { guild, roleId, action, target, actorId, retro } = run;
  const details = { actorId, action, roleId, target, retro };
  const counts = { changed: 0, skipped: 0, failed: 0 };
  let stopped: string | undefined;
  try {
    stopped = stopReason(run);
    const members = stopped
      ? undefined
      : await guild.members.fetch().catch((error: unknown) => {
          container.logger.warn(`role run: could not fetch the members of ${guild.id}`, error);
          stopped = 'could not fetch the member list';
          return undefined;
        });
    const reason = retro || !actorId ? 'always-role' : `role command by ${actorId}`;
    for (const member of members?.values() ?? []) {
      if (!isTargeted(member, run)) continue;
      stopped = stopReason(run);
      if (stopped) break;
      if (
        member.roles.cache.has(roleId) === (action === 'add') ||
        (retro && alwaysRoleGrantBlocked(member, roleId))
      ) {
        counts.skipped++;
        continue;
      }
      // One id at a time: an array would replace all the member's roles with cached ones.
      try {
        if (retro) {
          const route = Routes.guildMemberRole(guild.id, member.user.id, roleId);
          await withModerationDispatch(
            {
              allow: (url, method) =>
                method === 'PUT' &&
                url.endsWith(route) &&
                isEligible(member) &&
                !stopReason(run) &&
                !alwaysRoleGrantBlocked(member, roleId),
            },
            () => member.roles.add(roleId, reason),
          );
        } else {
          await member.roles[action](roleId, reason);
        }
        counts.changed++;
      } catch (error) {
        if (retro && error instanceof ModerationDispatchRefused) {
          stopped = stopReason(run);
          if (stopped) break;
          counts.skipped++;
        } else {
          counts.failed++;
        }
      }
    }
  } catch (error) {
    container.logger.error(`role run failed in ${guild.id}`, error);
    stopped = 'unexpected error';
  } finally {
    void logMod(guild.id, { type: 'role_run_finished', ...details, ...counts, stopped });
  }
}

function enqueue(run: BulkRun): void {
  const guildId = run.guild.id;
  const next: Promise<void> = (runs.get(guildId) ?? Promise.resolve())
    .then(() => {
      if (run.retro) waitingRetro.delete(`${guildId}:${run.roleId}`);
      return execute(run);
    })
    .finally(() => {
      if (runs.get(guildId) === next) runs.delete(guildId);
    });
  runs.set(guildId, next);
}

export function isRunActive(guildId: string): boolean {
  return runs.has(guildId);
}

export function startRoleRun(run: BulkRun): 'started' | 'busy' {
  if (isRunActive(run.guild.id)) return 'busy';
  enqueue(run);
  return 'started';
}

/** Adds a new always-role to the existing humans, after any run already going. */
export function queueRetroRun(guild: Guild, roleId: string, actorId: string): 'started' | 'queued' {
  const key = `${guild.id}:${roleId}`;
  if (waitingRetro.has(key)) return 'queued';
  const waiting = isRunActive(guild.id);
  waitingRetro.add(key);
  enqueue({ guild, roleId, actorId, action: 'add', target: 'humans', retro: true });
  return waiting ? 'queued' : 'started';
}

export async function whenRunsIdle(guildId: string): Promise<void> {
  while (isRunActive(guildId)) await runs.get(guildId);
}
