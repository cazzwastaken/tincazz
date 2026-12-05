import { container } from '@sapphire/framework';
import type { Guild, GuildAuditLogsEntry } from 'discord.js';
import { antinukeLimits } from './config.js';
import { respondToNuke } from './respond.js';
import { antinukeSettings, isTrusted } from './store.js';
import {
  type NukeAction,
  type NukeTracker,
  nukeActionOf,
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

/** Whether anti-nuke never counts this person: the owner, this bot and trusted IDs. */
export function isNukeExempt(guild: Guild, actorId: string): boolean {
  return (
    actorId === guild.ownerId ||
    actorId === container.client.user?.id ||
    isTrusted(container.db, guild.id, actorId)
  );
}

/**
 * Counts one destructive action against `actorId` when anti-nuke is on and they are not exempt,
 * and starts a response (without waiting for it) when they reach the threshold. Never throws.
 * Returns whether a response started.
 */
export function countNukeAction(
  guild: Guild,
  input: { actorId: string; id: string; at: number; action: NukeAction },
): boolean {
  try {
    const settings = antinukeSettings(container.db, guild.id);
    if (!settings.enabled || isNukeExempt(guild, input.actorId)) return false;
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
    void respondToNuke(guild, input.actorId, summary, settings);
    return true;
  } catch {
    container.logger.error(`Anti-nuke: could not count an action in ${guild.id}`);
    return false;
  }
}

/**
 * A raw audit log entry: bans, kicks, channel deletes and role deletes count against whoever made
 * them, at the entry's own time, each entry once. Independent of the mod log and its budget.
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
