import { container } from '@sapphire/framework';
import type { Guild, GuildAuditLogsEntry } from 'discord.js';
import { track } from '../../shutdown.js';
import { antinukeLimits } from './config.js';
import { respondToNuke } from './respond.js';
import { antinukeSettings, isTrusted } from './store.js';
import {
  type NukeAction,
  type NukeTracker,
  nukeActionOf,
  recentNukeActions,
  recordNukeAction,
  sweepNukeTracker,
} from './tracker.js';

declare module '@sapphire/pieces' {
  interface Container {
    antinukeTracker?: NukeTracker;
    /** When the tracker was last swept of quiet servers. */
    antinukeSweptAt?: number;
  }
}

const sweepEveryMs = 60_000;

/** The shared tracker, on the container so every loaded copy of this module uses the same one. */
export function nukeTracker(): NukeTracker {
  container.antinukeTracker ??= new Map();
  return container.antinukeTracker;
}

/**
 * Counts one destructive action when anti-nuke is on, except for the owner and this bot,
 * and starts a response (without waiting for it; a shutdown does) when they reach the threshold. Never throws.
 * Returns whether a response started.
 */
export function countNukeAction(
  guild: Guild,
  input: { actorId: string; id: string; at: number; action: NukeAction },
): boolean {
  try {
    const settings = antinukeSettings(container.db, guild.id);
    if (
      !settings.enabled ||
      input.actorId === guild.ownerId ||
      input.actorId === container.client.user?.id
    ) {
      return false;
    }
    const windowMs = settings.windowSeconds * 1000;
    const tracker = nukeTracker();
    const now = Date.now();
    if (now - (container.antinukeSweptAt ?? 0) >= sweepEveryMs) {
      container.antinukeSweptAt = now;
      // The longest window any server may use, so no server's actions are dropped early.
      sweepNukeTracker(tracker, now, antinukeLimits.maxWindowSeconds * 1000);
    }
    const summary = recordNukeAction(tracker, {
      ...input,
      guildId: guild.id,
      threshold: settings.threshold,
      windowMs,
    });
    if (!summary) return false;
    void track(respondToNuke(guild, input.actorId, summary, settings));
    return true;
  } catch {
    container.logger.error(`Anti-nuke: could not count an action in ${guild.id}`);
    return false;
  }
}

export interface NukeAllowance {
  /** Actions the actor can still make now without reaching the threshold. */
  left: number;
  threshold: number;
  windowSeconds: number;
}

/**
 * How many counted actions an actor has left, for a tool that makes several at once: it refuses
 * what would set off a response instead of doing it. Undefined when nothing limits them:
 * anti-nuke is off, or they are the owner or trusted (who are never quarantined).
 */
export function nukeAllowance(guild: Guild, actorId: string): NukeAllowance | undefined {
  const { enabled, threshold, windowSeconds } = antinukeSettings(container.db, guild.id);
  if (!enabled || actorId === guild.ownerId || isTrusted(container.db, guild.id, actorId)) {
    return undefined;
  }
  const recent = recentNukeActions(nukeTracker(), {
    guildId: guild.id,
    actorId,
    now: Date.now(),
    windowMs: windowSeconds * 1000,
  });
  return { left: Math.max(0, threshold - 1 - recent), threshold, windowSeconds };
}

/**
 * Bans, kicks, prunes, channel deletes and role deletes count against whoever made them, at the
 * entry's own time, once per entry. Independent of the mod log and its budget.
 */
export function onAntinukeAuditEntry(
  entry: Pick<GuildAuditLogsEntry, 'action' | 'createdTimestamp' | 'executorId' | 'id'>,
  guild: Guild,
): boolean {
  const action = nukeActionOf(entry.action);
  if (!action || !entry.executorId) return false;
  return countNukeAction(guild, {
    actorId: entry.executorId,
    id: `audit:${entry.id}`,
    at: entry.createdTimestamp,
    action,
  });
}
