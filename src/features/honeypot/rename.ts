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
  honeypot,
  honeypotNaming,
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

/** Why a rotating honeypot whose channel the bot can't see is not renamed. */
export const honeypotRotationChannelMissing = (id: string) =>
  `I can't find <#${id}>, so I can't rename it. Set the honeypot again with \`/settings honeypot set\`.`;

/**
 * Starts a blocked rotation's episode: one `honeypot_rotation_blocked` config alert, then none
 * until a rename works or staff change the rotation.
 */
function alertRotationBlocked(
  guildId: string,
  channelId: string,
  reason: string,
  deps: RotationDeps,
): void {
  if (setHoneypotRotationBlocked(deps.db, guildId, true, deps.now)) {
    deps.log(guildId, { type: 'honeypot_rotation_blocked', channelId, reason });
  }
}

/**
 * Unconfirmed scheduled renames in a row, per server: any answer from Discord (a rename, a rate
 * limit, a refusal) or a run blocked before asking ends the run. In memory: a restart starts the
 * count over, which only delays the alert by a few hours (the rotation runs at most hourly).
 */
const unconfirmedRenames = new Map<string, number>();

/** Forgets every server's run of unconfirmed renames (tests). */
export function forgetUnconfirmedRenames(): void {
  unconfirmedRenames.clear();
}

/** Why a rotation whose renames keep going unanswered is reported. */
export const honeypotRenamesUnconfirmed = (count: number) =>
  `Discord did not answer the last ${count} scheduled renames, so I can't tell whether they worked. Check the channel's name and that I can still rename it.`;

/**
 * Gives one server's honeypot a new name from the list. A rename the bot can't make, or
 * `unconfirmedRenamesBeforeAlert` in a row Discord never answered, posts one config alert until a
 * rename works again or staff change the rotation.
 */
export async function rotateHoneypotName(
  guildId: string,
  channel: RenameableChannel,
  me: GuildMember,
  deps: RotationDeps,
): Promise<RotationOutcome> {
  const { db, now } = deps;
  const alert = (reason: string) => alertRotationBlocked(guildId, channel.id, reason, deps);
  const problem = honeypotRenameProblem(channel, me);
  if (problem !== undefined) {
    unconfirmedRenames.delete(guildId);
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
  // Discord answered, so the renames are no longer going unanswered in a row.
  if (outcome !== 'unknown') unconfirmedRenames.delete(guildId);
  if (outcome === 'renamed') setHoneypotRotationBlocked(db, guildId, false, now);
  // Nothing changed (or, unconfirmed, maybe nothing), so the next hourly run tries again rather
  // than a day or a week later: the claim is also the rotation's clock. An unconfirmed rename that
  // did go through is renamed once more an hour later, well past the cooldown, which is harmless.
  if (outcome !== 'renamed') releaseHoneypotRename(db, guildId, now, claim.previous);
  if (outcome === 'refused') alert('Discord refused the rename.');
  if (outcome === 'unknown') {
    const count = (unconfirmedRenames.get(guildId) ?? 0) + 1;
    unconfirmedRenames.set(guildId, count);
    // Once per episode, like the others (`alertRotationBlocked`); later ones stay quiet.
    if (count >= honeypotConfig.unconfirmedRenamesBeforeAlert) {
      alert(honeypotRenamesUnconfirmed(count));
    }
  }
  return outcome;
}

/** The rotating honeypot of a server, read now: undefined when it's no longer due a rename. */
function dueHoneypot(db: DbOrTx, guildId: string, now: number): string | undefined {
  const { channelId } = honeypot(db, guildId);
  const { rotation, renamedAt } = honeypotNaming(db, guildId);
  if (channelId === undefined || rotation === 'off') return undefined;
  return rotationDue(rotation, renamedAt, now, scheduler.tickMs / 2) ? channelId : undefined;
}

/** Waits between two servers' renames without keeping the process alive on shutdown. */
const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * The hourly job that renames each rotating honeypot when it is due, a pause after each server that
 * sent Discord a request. Staff can rename the honeypot, move it or stop the rotation during those
 * pauses, so each server is read again right before its turn, and claims use the time of the
 * request rather than the tick's.
 */
export function createHoneypotRotationJob(
  options: { random?: () => number; staggerMs?: number; clock?: () => number } = {},
): Job {
  const {
    random = Math.random,
    staggerMs = honeypotConfig.renameStaggerMs,
    clock = Date.now,
  } = options;
  const requested: RotationOutcome[] = ['renamed', 'rate-limited', 'refused', 'unknown'];
  return {
    name: 'honeypot-rename',
    // Every tick: each server keeps its own schedule.
    everyMs: 0,
    async run(client) {
      const db = container.db;
      let paceNext = false;
      for (const { guildId } of honeypotRotatingGuilds(db)) {
        if (dueHoneypot(db, guildId, clock()) === undefined) continue;
        if (paceNext) {
          await pause(staggerMs);
          paceNext = false;
        }
        const channelId = dueHoneypot(db, guildId, clock());
        if (channelId === undefined) continue;
        const guild = client.guilds.cache.get(guildId);
        const me = guild?.members.me;
        // Not cached or in an outage: the bot left, or the server is down for now.
        if (!guild || guild.available === false || !me) continue;
        const channel = guild.channels.cache.get(channelId);
        if (!channel || !('setName' in channel)) {
          // Deleted while the bot was offline, say: staff must hear of it, once per episode.
          alertRotationBlocked(guildId, channelId, honeypotRotationChannelMissing(channelId), {
            db,
            now: clock(),
            random,
            log: (id, event) => void logConfig(id, event),
          });
          continue;
        }
        try {
          const outcome = await rotateHoneypotName(guildId, channel as RenameableChannel, me, {
            db,
            now: clock(),
            random,
            log: (id, event) => void logConfig(id, event),
          });
          paceNext = requested.includes(outcome);
          if (outcome === 'unknown') {
            container.logger.warn(`Honeypot: rename in guild ${guildId} was not confirmed`);
          }
        } catch (error) {
          // It may have reached Discord before failing.
          paceNext = true;
          container.logger.warn(`Honeypot: rotation failed in guild ${guildId}`, error);
        }
      }
      return true;
    },
  };
}
