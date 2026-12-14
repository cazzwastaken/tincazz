import { container } from '@sapphire/framework';
import { type GuildMember, PermissionFlagsBits, type PermissionsBitField } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import type { ConfigEvent } from '../logs/events.js';
import { logConfig } from '../logs/send.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { ModerationDispatchRefused, withModerationDispatch } from '../moderation/rest.js';
import { scheduler } from '../scheduler/config.js';
import type { Job } from '../scheduler/runner.js';
import { honeypotConfig } from './config.js';
import { pickHoneypotName, rotationDue } from './names.js';
import {
  claimHoneypotRename,
  honeypotRotatingGuilds,
  releaseHoneypotRename,
  setHoneypotRotationBlocked,
} from './store.js';

export interface RenameableChannel {
  id: string;
  name: string;
  permissionsFor(member: GuildMember): Readonly<PermissionsBitField> | null;
  /** Resolves with the channel as Discord saved it (Discord may adjust the name). */
  setName(name: string, reason?: string): Promise<{ name: string }>;
}

/** Why the bot can't rename the channel, or undefined when it can. */
export function honeypotRenameProblem(
  channel: Pick<RenameableChannel, 'id' | 'permissionsFor'>,
  me: GuildMember,
): string | undefined {
  const permissions = channel.permissionsFor(me);
  if (
    !permissions?.has(PermissionFlagsBits.ViewChannel) ||
    !permissions.has(PermissionFlagsBits.ManageChannels)
  ) {
    return `I need View Channel and Manage Channels in <#${channel.id}> to rename it.`;
  }
  return undefined;
}

/**
 * `renamed`; `rate-limited` (Discord refused it for now, nothing changed); `refused` (a definite
 * rejection, such as a missing permission); `unknown` (no answer, it may have applied).
 */
export type RenameOutcome = 'renamed' | 'rate-limited' | 'refused' | 'unknown';

/** With `renamed`, the name Discord saved. */
export type RenameResult =
  | { outcome: 'renamed'; name: string }
  | { outcome: Exclude<RenameOutcome, 'renamed'> };

/**
 * Renames the channel without waiting out a rate limit: discord.js would otherwise hold the request
 * for up to 10 minutes (two renames per channel per 10 minutes) and stall the reply or the job.
 */
export async function renameChannel(
  channel: Pick<RenameableChannel, 'setName'>,
  name: string,
  reason: string,
): Promise<RenameResult> {
  try {
    const saved = await withModerationDispatch({ retryRateLimit: false }, () =>
      channel.setName(name, reason),
    );
    return { outcome: 'renamed', name: saved?.name ?? name };
  } catch (error) {
    if (error instanceof ModerationDispatchRefused) return { outcome: 'rate-limited' };
    return { outcome: classifyDiscordError(error) === 'refused' ? 'refused' : 'unknown' };
  }
}

export interface RotationDeps {
  db: DbOrTx;
  now: number;
  random(): number;
  log(guildId: string, event: ConfigEvent): void;
}

export type RotationOutcome = RenameOutcome | 'blocked' | 'cooling-down';

/**
 * Gives one server's honeypot a new name from the list. A rename the bot can't make posts one
 * config alert until a rename works again or staff change the rotation.
 */
export async function rotateHoneypotName(
  guildId: string,
  channel: RenameableChannel,
  me: GuildMember,
  deps: RotationDeps,
): Promise<RotationOutcome> {
  const { db, now } = deps;
  const alert = (reason: string) => {
    if (setHoneypotRotationBlocked(db, guildId, true, now)) {
      deps.log(guildId, { type: 'honeypot_rotation_blocked', channelId: channel.id, reason });
    }
  };
  const problem = honeypotRenameProblem(channel, me);
  if (problem !== undefined) {
    alert(problem);
    return 'blocked';
  }
  const claim = claimHoneypotRename(db, guildId, now, honeypotConfig.renameCooldownMs);
  if (!claim.claimed) return 'cooling-down';
  const { outcome } = await renameChannel(
    channel,
    pickHoneypotName(channel.name, deps.random),
    honeypotConfig.rotationReason,
  );
  if (outcome === 'renamed') setHoneypotRotationBlocked(db, guildId, false, now);
  // Nothing changed, so the next hourly run may try again rather than a day or a week later.
  if (outcome === 'rate-limited' || outcome === 'refused') {
    releaseHoneypotRename(db, guildId, now, claim.previous);
  }
  if (outcome === 'refused') alert('Discord refused the rename.');
  return outcome;
}

/** The hourly job that renames each rotating honeypot when it is due, servers a pause apart. */
export function createHoneypotRotationJob(
  options: { random?: () => number; staggerMs?: number } = {},
): Job {
  const { random = Math.random, staggerMs = honeypotConfig.renameStaggerMs } = options;
  return {
    name: 'honeypot-rename',
    // Every tick: each server keeps its own schedule.
    everyMs: 0,
    async run(client, now) {
      let renamed = 0;
      for (const { guildId, channelId, rotation, renamedAt } of honeypotRotatingGuilds(
        container.db,
      )) {
        if (!rotationDue(rotation, renamedAt, now, scheduler.tickMs / 2)) continue;
        const guild = client.guilds.cache.get(guildId);
        const channel = guild?.channels.cache.get(channelId);
        const me = guild?.members.me;
        if (!channel || !me || !('setName' in channel)) continue;
        if (renamed > 0) await new Promise((resolve) => setTimeout(resolve, staggerMs));
        renamed += 1;
        try {
          const outcome = await rotateHoneypotName(guildId, channel as RenameableChannel, me, {
            db: container.db,
            now,
            random,
            log: (id, event) => void logConfig(id, event),
          });
          if (outcome === 'unknown') {
            container.logger.warn(`Honeypot: rename in guild ${guildId} was not confirmed`);
          }
        } catch (error) {
          container.logger.warn(`Honeypot: rotation failed in guild ${guildId}`, error);
        }
      }
      return true;
    },
  };
}
