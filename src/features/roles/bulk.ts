import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, Routes } from 'discord.js';
import { stopOnShutdown, track } from '../../shutdown.js';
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

/**
 * Why a run the shutdown stopped is unfinished, as its `role_run_finished` card says. A run lives
 * in memory only, so it is not resumed: a staff run is run again (members it already changed are
 * skipped), and the hourly `always-roles` job gives an always-role to whoever a retro run missed.
 */
export const stoppedByRestart = {
  staff: 'the bot restarted: run the command again to finish',
  retro: 'the bot restarted: the hourly always-role check finishes it',
} as const;

let restarting = false;
let hooked = false;
/** Runs waiting on a member list: the shutdown wakes them so they stop waiting. */
const waiting = new Set<() => void>();

/**
 * `work`, or undefined once the shutdown begins. Each wait leaves `waiting` when it ends: one
 * promise shared by every run would keep each run's member list alive until the process exits.
 */
async function unlessRestart<T>(work: Promise<T>): Promise<T | undefined> {
  if (restarting) return undefined;
  let wake = () => {};
  const restart = new Promise<undefined>((resolve) => {
    wake = () => resolve(undefined);
  });
  waiting.add(wake);
  try {
    return await Promise.race([work, restart]);
  } finally {
    waiting.delete(wake);
  }
}

/**
 * Stops every run, going or queued, before its next change. Each still logs how far it got, and
 * the shutdown waits for that (`track`). Called by the shutdown (`stopOnShutdown`).
 */
export function stopRoleRuns(): void {
  restarting = true;
  for (const wake of waiting) wake();
}

/** Checked before every change: the role and settings can change while a run is going. */
function stopReason({ guild, roleId, action, retro, actorId }: BulkRun): string | undefined {
  if (restarting) return retro ? stoppedByRestart.retro : stoppedByRestart.staff;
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
      : // A large server's list can take longer than a shutdown waits.
        await unlessRestart(
          guild.members.fetch().catch((error: unknown) => {
            container.logger.warn(`role run: could not fetch the members of ${guild.id}`, error);
            stopped = 'could not fetch the member list';
            return undefined;
          }),
        );
    if (!members) stopped ??= stopReason(run);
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
    // Tracked, so a run the shutdown stopped still says so before the process exits.
    void track(logMod(guild.id, { type: 'role_run_finished', ...details, ...counts, stopped }));
  }
}

function enqueue(run: BulkRun): void {
  const guildId = run.guild.id;
  if (!hooked) {
    hooked = true;
    stopOnShutdown(stopRoleRuns);
  }
  const next: Promise<void> = (runs.get(guildId) ?? Promise.resolve())
    .then(() => {
      if (run.retro) waitingRetro.delete(`${guildId}:${run.roleId}`);
      return execute(run);
    })
    .finally(() => {
      if (runs.get(guildId) === next) runs.delete(guildId);
    });
  runs.set(guildId, next);
  // A shutdown waits for the run to notice it and log where it stopped.
  void track(next);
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
