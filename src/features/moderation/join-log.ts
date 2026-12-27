import { container } from '@sapphire/framework';
import type { GuildMember, PartialGuildMember } from 'discord.js';
import { stopOnShutdown, track } from '../../shutdown.js';
import { softbannedAround } from '../honeypot/guard.js';
import { logMod } from '../logs/send.js';
import { cachedGuildSettings } from '../settings/cache.js';
import { countCases, hasRemovalCase } from './cases.js';

/**
 * The join and leave log (`/settings logs joins`, off by default): one mod log card per join and
 * leave, and one summary for the rest of a burst, so a raid can't flood the log or the REST queue.
 *
 * A leave is held for a few seconds first, because Discord sends the same event for a kick or a
 * ban. Those have a card of their own (a case, a honeypot softban, or the audit log card of a
 * removal made outside the bot), so the leave is dropped when one of them explains it. Nothing here
 * asks Discord anything: what the bot can't know shows as an ordinary leave.
 */

export const joinLogLimits = {
  windowMs: 60_000,
  /** Joins and leaves with their own card per server and window; the rest share a summary. */
  cardsPerWindow: 5,
  /** Members of each kind a summary names. */
  summaryNames: 10,
  /** How long a leave waits for the audit entry that may explain it. */
  leaveHoldMs: 5_000,
  /** How long an audit entry waits for its leave. */
  removalTtlMs: 30_000,
  /** How long before the leave a kick's or ban's case can start: its DM and Discord come first. */
  caseWindowMs: 5 * 60_000,
  /** Accounts younger than this are marked as new. */
  newAccountMs: 7 * 24 * 60 * 60_000,
  /** How far this clock and Discord's may be apart. */
  clockSkewMs: 5_000,
};

interface Burst {
  cards: number;
  joined: string[];
  joinedCount: number;
  left: string[];
  leftCount: number;
  bots: number;
  /** Of the joins: accounts younger than a week, and members with earlier cases. */
  newAccounts: number;
  withCases: number;
  timer: NodeJS.Timeout;
}

interface Leave {
  guildId: string;
  userId: string;
  bot: boolean;
  /** null: the member was not cached, so Discord didn't say. */
  joinedAt: number | null;
  at: number;
  timer: NodeJS.Timeout;
}

interface JoinLogState {
  bursts: Map<string, Burst>;
  leaves: Set<Leave>;
  /** `guildId:userId` to when a kick or ban made outside this bot was seen, oldest first. */
  removals: Map<string, number>;
  stopped: boolean;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Held leaves, noted removals and open burst windows. */
    memberJoinLog?: JoinLogState;
  }
}

// On the container so every loaded copy of this module (pieces included) shares one state.
function joinLogState(): JoinLogState {
  const existing = container.memberJoinLog;
  if (existing) return existing;
  const state: JoinLogState = {
    bursts: new Map(),
    leaves: new Set(),
    removals: new Map(),
    stopped: false,
  };
  container.memberJoinLog = state;
  // A shutdown posts what is held instead of losing it. Later events are dropped: a timer for them
  // would never fire.
  stopOnShutdown(() => {
    for (const leave of state.leaves) settleLeave(state, leave);
    for (const guildId of [...state.bursts.keys()]) closeBurst(state, guildId);
    state.stopped = true;
  });
  return state;
}

/** Whether joins and leaves are posted here: on, with a mod log to post them to. */
function joinLogOn(guildId: string): boolean {
  const settings = cachedGuildSettings(container.db, guildId);
  return settings?.joinLogs === true && settings.modLogChannelId !== null;
}

function closeBurst({ bursts }: JoinLogState, guildId: string): void {
  const burst = bursts.get(guildId);
  if (!burst) return;
  bursts.delete(guildId);
  clearTimeout(burst.timer);
  const { joined, joinedCount, left, leftCount, bots, newAccounts, withCases } = burst;
  // Turned off while the window was open: post nothing more.
  if (joinedCount + leftCount === 0 || !joinLogOn(guildId)) return;
  void track(
    logMod(guildId, {
      type: 'member_burst',
      joined,
      joinedCount,
      left,
      leftCount,
      bots,
      newAccounts,
      withCases,
    }),
  );
}

function burstFor(state: JoinLogState, guildId: string): Burst {
  const existing = state.bursts.get(guildId);
  if (existing) return existing;
  const burst: Burst = {
    cards: 0,
    joined: [],
    joinedCount: 0,
    left: [],
    leftCount: 0,
    bots: 0,
    newAccounts: 0,
    withCases: 0,
    timer: setTimeout(() => closeBurst(state, guildId), joinLogLimits.windowMs),
  };
  burst.timer.unref();
  state.bursts.set(guildId, burst);
  return burst;
}

/** Logs a join. Synchronous and never throws, so it can't hold up or break the join's other work. */
export function logMemberJoin({ guild, user, joinedTimestamp }: GuildMember): void {
  try {
    if (!joinLogOn(guild.id)) return;
    const state = joinLogState();
    if (state.stopped) return;
    const at = joinedTimestamp ?? Date.now();
    const cases = countCases(container.db, guild.id, user.id, at);
    const isNew = at - user.createdTimestamp < joinLogLimits.newAccountMs;
    const burst = burstFor(state, guild.id);
    if (burst.cards < joinLogLimits.cardsPerWindow) {
      burst.cards++;
      void track(
        logMod(
          guild.id,
          {
            type: 'member_joined',
            userId: user.id,
            bot: user.bot,
            accountCreatedAt: user.createdTimestamp,
            isNew,
            cases,
          },
          at,
        ),
      );
      return;
    }
    burst.joinedCount++;
    if (burst.joined.length < joinLogLimits.summaryNames) burst.joined.push(user.id);
    if (user.bot) burst.bots++;
    if (isNew) burst.newAccounts++;
    if (cases > 0) burst.withCases++;
  } catch (error) {
    container.logger.error(`Join log: could not log the join of ${user.id} in ${guild.id}`, error);
  }
}

/** Whether a card of its own already tells staff why this member is gone. */
function removalLogged({ removals }: JoinLogState, leave: Leave): boolean {
  const { guildId, userId, joinedAt, at } = leave;
  const { caseWindowMs, clockSkewMs, removalTtlMs } = joinLogLimits;
  const key = `${guildId}:${userId}`;
  const noted = removals.get(key);
  // One audit entry explains one leave: they may come back and leave by themselves.
  removals.delete(key);
  if (noted !== undefined && Date.now() - noted < removalTtlMs) return true;
  // A case from before this membership was about an earlier one.
  const since = Math.max(at - caseWindowMs, (joinedAt ?? 0) - clockSkewMs);
  return (
    hasRemovalCase(container.db, guildId, userId, since, at) ||
    softbannedAround(guildId, userId, at - clockSkewMs)
  );
}

function settleLeave(state: JoinLogState, leave: Leave): void {
  state.leaves.delete(leave);
  clearTimeout(leave.timer);
  const { guildId, userId, bot, joinedAt, at } = leave;
  try {
    if (!joinLogOn(guildId) || removalLogged(state, leave)) return;
    const burst = burstFor(state, guildId);
    if (burst.cards < joinLogLimits.cardsPerWindow) {
      burst.cards++;
      void track(logMod(guildId, { type: 'member_left', userId, bot, joinedAt, leftAt: at }, at));
      return;
    }
    burst.leftCount++;
    if (burst.left.length < joinLogLimits.summaryNames) burst.left.push(userId);
    if (bot) burst.bots++;
  } catch (error) {
    container.logger.error(`Join log: could not log the leave of ${userId} in ${guildId}`, error);
  }
}

/** Logs a leave once the hold is over. Synchronous and never throws, like `logMemberJoin`. */
export function logMemberLeave({
  guild,
  user,
  joinedTimestamp,
}: GuildMember | PartialGuildMember): void {
  try {
    if (!joinLogOn(guild.id)) return;
    const state = joinLogState();
    if (state.stopped) return;
    const leave: Leave = {
      guildId: guild.id,
      userId: user.id,
      bot: user.bot === true,
      joinedAt: joinedTimestamp,
      at: Date.now(),
      timer: setTimeout(() => settleLeave(state, leave), joinLogLimits.leaveHoldMs),
    };
    leave.timer.unref();
    state.leaves.add(leave);
  } catch (error) {
    container.logger.error(`Join log: could not log the leave of ${user.id} in ${guild.id}`, error);
  }
}

/** Notes a kick or ban made outside this bot, whose audit log card stands for the leave. */
export function noteRemoval(guildId: string, userId: string): void {
  if (!joinLogOn(guildId)) return;
  const { removals } = joinLogState();
  const now = Date.now();
  for (const [key, at] of removals) {
    if (now - at < joinLogLimits.removalTtlMs) break;
    removals.delete(key);
  }
  const key = `${guildId}:${userId}`;
  // Deleted first, so the map stays oldest first.
  removals.delete(key);
  removals.set(key, now);
}

/** Forgets everything held; for tests. */
export function resetJoinLog(): void {
  const state = container.memberJoinLog;
  if (!state) return;
  for (const { timer } of state.leaves) clearTimeout(timer);
  for (const { timer } of state.bursts.values()) clearTimeout(timer);
  // Its shutdown hook stays registered and must find nothing.
  state.leaves.clear();
  state.bursts.clear();
  delete container.memberJoinLog;
}
