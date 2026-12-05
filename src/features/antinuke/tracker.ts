import { AuditLogEvent } from 'discord.js';
import { antinukeLimits } from './config.js';

/** The destructive actions anti-nuke counts. */
const nukeActions = ['ban', 'kick', 'prune', 'channel-delete', 'role-delete'] as const;
export type NukeAction = (typeof nukeActions)[number];

/** The counted action for an audit log entry type, or undefined for every other type. */
export function nukeActionOf(type: AuditLogEvent): NukeAction | undefined {
  switch (type) {
    case AuditLogEvent.MemberBanAdd:
      return 'ban';
    case AuditLogEvent.MemberKick:
      return 'kick';
    case AuditLogEvent.MemberPrune:
      return 'prune';
    case AuditLogEvent.ChannelDelete:
      return 'channel-delete';
    case AuditLogEvent.RoleDelete:
      return 'role-delete';
    default:
      return undefined;
  }
}

interface ActorWindow {
  /** Counted actions, oldest first, by the time Discord (or the bot) recorded them. */
  events: { at: number; action: NukeAction }[];
  /** No new response before this time: one response per actor per window. */
  quietUntil: number;
  /** The latest action seen, for pruning. */
  lastAt: number;
}

interface GuildWindow {
  actors: Map<string, ActorWindow>;
  /** Action IDs already counted, with their time, oldest first. */
  seen: Map<string, number>;
}

/** Everything anti-nuke remembers, per server. Kept in memory only: a restart starts afresh. */
export type NukeTracker = Map<string, GuildWindow>;

export interface NukeInput {
  guildId: string;
  actorId: string;
  /** Unique per action: the audit entry ID, or the case for an action through this bot. */
  id: string;
  at: number;
  action: NukeAction;
  threshold: number;
  windowMs: number;
}

/** What one person did in the window that set off a response. */
export interface NukeSummary {
  counts: Partial<Record<NukeAction, number>>;
  total: number;
  firstAt: number;
  lastAt: number;
}

/**
 * Counts one action and says whether its actor has now reached the threshold within any window of
 * `windowMs` that contains it. Each ID counts once. Once a response is due the actor's count starts
 * over and no other response comes for a window. Never throws.
 */
export function recordNukeAction(tracker: NukeTracker, input: NukeInput): NukeSummary | undefined {
  const { guildId, actorId, id, at, action, threshold, windowMs } = input;
  let guild = tracker.get(guildId);
  if (!guild) {
    guild = { actors: new Map(), seen: new Map() };
    tracker.set(guildId, guild);
  }
  if (guild.seen.has(id)) return undefined;
  guild.seen.set(id, at);
  pruneGuild(guild, at, windowMs);

  let actor = guild.actors.get(actorId);
  if (!actor) {
    actor = { events: [], quietUntil: 0, lastAt: at };
    guild.actors.set(actorId, actor);
    // Map order is insertion order: the first actor is the one tracked longest.
    if (guild.actors.size > antinukeLimits.maxActorsPerGuild) {
      const oldest = guild.actors.keys().next().value;
      if (oldest !== undefined) guild.actors.delete(oldest);
    }
  }
  actor.lastAt = Math.max(actor.lastAt, at);
  if (at < actor.quietUntil) return undefined;

  // Kept sorted: audit entries can arrive slightly out of order.
  let index = actor.events.length;
  while (index > 0 && (actor.events[index - 1]?.at ?? 0) > at) index--;
  actor.events.splice(index, 0, { at, action });
  const horizon = actor.lastAt - windowMs;
  while ((actor.events[0]?.at ?? horizon) < horizon) actor.events.shift();

  // The window ending at or after this action with the most actions in it.
  const { events } = actor;
  let start = 0;
  for (let end = 0; end < events.length; end++) {
    const endAt = events[end]?.at ?? 0;
    while ((events[start]?.at ?? endAt) <= endAt - windowMs) start++;
    if (end - start + 1 < threshold || endAt < at || (events[start]?.at ?? 0) > at) continue;
    const counted = events.slice(start, end + 1);
    const counts: NukeSummary['counts'] = {};
    for (const event of counted) counts[event.action] = (counts[event.action] ?? 0) + 1;
    actor.events = [];
    actor.quietUntil = endAt + windowMs;
    return {
      counts,
      total: counted.length,
      firstAt: counted[0]?.at ?? at,
      lastAt: endAt,
    };
  }
  return undefined;
}

/** Forgets what was seen long enough ago that it can no longer count. */
function pruneGuild(guild: GuildWindow, now: number, windowMs: number) {
  // Twice the window: an entry that late is no longer a duplicate worth catching.
  const horizon = now - 2 * windowMs;
  for (const [id, at] of guild.seen) {
    if (guild.seen.size <= antinukeLimits.maxSeenPerGuild && at >= horizon) break;
    guild.seen.delete(id);
  }
  for (const [actorId, actor] of guild.actors) {
    if (actor.lastAt < horizon && actor.quietUntil <= now) guild.actors.delete(actorId);
  }
}

/** Drops servers with nothing recent, so memory follows activity. */
export function sweepNukeTracker(tracker: NukeTracker, now: number, windowMs: number) {
  for (const [guildId, guild] of tracker) {
    pruneGuild(guild, now, windowMs);
    // `seen` is pruned in insertion order, so an old ID may outlive the horizon behind a newer one;
    // a server with no actors left has nothing worth keeping.
    if (guild.actors.size === 0) tracker.delete(guildId);
  }
}

/** Starts an actor's count over, after the owner restored them. */
export function forgetNukeActor(tracker: NukeTracker, guildId: string, actorId: string) {
  tracker.get(guildId)?.actors.delete(actorId);
}
