import { container } from '@sapphire/framework';
import { AuditLogEvent } from 'discord.js';
import {
  type LogTamperAuditEntry,
  type LogTamperAuditRead,
  logTamperLimits,
} from './log-tamper-ports.js';

/** Why the deleter is not named. */
export type DeleterReason =
  'known' | 'unreadable' | 'ambiguous' | 'contested' | 'no-match' | 'no-executor';

export interface DeleterFact {
  executorId?: string | undefined;
  reason: DeleterReason;
}

/** How many deletes of one author's messages an audit entry stands for. */
export function deletes(entry: LogTamperAuditEntry): number {
  // Discord raises a message delete entry's count instead of writing a new entry; a bulk entry is one.
  if (entry.action !== AuditLogEvent.MessageDelete) return 1;
  const { count } = entry;
  return count !== undefined && Number.isInteger(count) && count > 0 ? count : 1;
}

/** What delete events have already taken from one audit entry. */
interface DeleteClaim {
  /** The deletes of the entry up to this number are taken. */
  upTo: number;
  /** When the claim is forgotten, in epoch milliseconds. */
  until: number;
}

/** A delete seen recently, and whether its deleter has been looked up already. */
interface RecentDelete {
  at: number;
  settled: boolean;
}

const deleteKey = (guildId: string, channelId: string, authorId: string | undefined) =>
  `${guildId}:${channelId}:${authorId ?? ''}`;

declare module '@sapphire/pieces' {
  interface Container {
    /** Audit entries already attributed to a delete event, by server and entry ID. */
    moderationDeleteClaims?: Map<string, Map<string, DeleteClaim>>;
    /** When recent deletes happened, by server, channel and author. */
    moderationRecentDeletes?: Map<string, RecentDelete[]>;
  }
}

/**
 * Notes that a message of this author was deleted in this channel. Call it as soon as the delete
 * is seen, before any wait or budget check, so a delete that is never logged still counts: the
 * audit log has one entry for a moderator's deletes and none for the author's own, and only the
 * number of deletes close together says whether one entry can be this delete's.
 *
 * Returns what to call once the deleter has been looked up: a delete that is done no longer
 * competes for an entry. One that is never settled (a card the budget dropped) keeps competing
 * until it is too old to matter.
 */
export function recordDelete(
  guildId: string,
  channelId: string,
  authorId: string | undefined,
  at: number,
): () => void {
  container.moderationRecentDeletes ??= new Map();
  const recent = container.moderationRecentDeletes;
  const horizon = at - 2 * logTamperLimits.contentionWindowMs;
  for (const [key, times] of recent) {
    // Entries are in time order, so a stale key is one whose newest delete is stale.
    if ((times.at(-1)?.at ?? 0) < horizon) recent.delete(key);
  }
  const key = deleteKey(guildId, channelId, authorId);
  const times = (recent.get(key) ?? []).filter((time) => time.at >= horizon);
  const recent_: RecentDelete = { at, settled: false };
  times.push(recent_);
  if (times.length > logTamperLimits.maxRecentDeletes) times.shift();
  recent.set(key, times);
  return () => {
    recent_.settled = true;
  };
}

/** How many deletes of this author's messages in this channel are being resolved around `at`, itself included. */
function contenders(
  guildId: string,
  channelId: string,
  authorId: string | undefined,
  at: number,
): number {
  const times = container.moderationRecentDeletes?.get(deleteKey(guildId, channelId, authorId));
  const near = (times ?? []).filter(
    (time) => !time.settled && Math.abs(time.at - at) <= logTamperLimits.contentionWindowMs,
  ).length;
  return Math.max(1, near);
}

function claimedUpTo(guildId: string, entryId: string, now: number): number {
  const held = container.moderationDeleteClaims?.get(guildId)?.get(entryId);
  return held && held.until > now ? held.upTo : 0;
}

/** Takes the deletes of an entry up to `upTo`. Claims expire, and each server keeps a bounded few. */
function claim(guildId: string, entryId: string, upTo: number, now: number): void {
  container.moderationDeleteClaims ??= new Map<string, Map<string, DeleteClaim>>();
  const servers = container.moderationDeleteClaims;
  // Claims are added in expiry order (one TTL), so pruning a server stops at its first live one.
  for (const [serverId, claims] of servers) {
    for (const [id, { until }] of claims) {
      if (until > now) break;
      claims.delete(id);
    }
    if (claims.size === 0) servers.delete(serverId);
  }
  const claims = servers.get(guildId) ?? new Map<string, DeleteClaim>();
  servers.set(guildId, claims);
  claims.delete(entryId);
  claims.set(entryId, { upTo, until: now + logTamperLimits.claimTtlMs });
  for (const id of claims.keys()) {
    if (claims.size <= logTamperLimits.maxClaims) break;
    claims.delete(id);
  }
}

/**
 * Who deleted a message, when Discord's audit log says so. A single delete names the author of the
 * deleted message, so a known author must match it; a bulk delete names no message at all. Two
 * entries that disagree about the executor leave the deleter unknown.
 *
 * An entry is only evidence when it is fresh: written since the baseline read, visible at event
 * time but written almost simultaneously, or raised since the baseline read. When the same
 * moderator deletes more of one author's messages in a channel, Discord raises the count of the
 * entry it already wrote and keeps its ID and time, so the entry's age says nothing about the
 * delete. Each new entry or count increase names one delete at most (the claim is kept on the
 * container, so every caller shares it), which keeps a moderator's entry from naming that author's
 * own next delete. The bot's own entries are never evidence: it marks its own deletes and skips them.
 */
export function resolveDeleter(
  read: LogTamperAuditRead,
  match: {
    guildId: string;
    action: AuditLogEvent;
    channelId: string;
    deletedAt: number;
    authorId?: string | undefined;
    count?: number | undefined;
    baseline: LogTamperAuditRead;
  },
): DeleterFact {
  if (!read.readable || !match.baseline.readable) return { reason: 'unreadable' };
  const { guildId, deletedAt } = match;
  const botId = container.client.user?.id;
  const seen = new Map(match.baseline.entries.map((entry) => [entry.id, entry] as const));
  // Each entry as the later read shows it, or as it was at event time when that read dropped it.
  const current = new Map(seen);
  for (const entry of read.entries) current.set(entry.id, entry);

  /** How many deletes of the entry came before this one, or undefined when none can be this one. */
  const deletesBefore = (entry: LogTamperAuditEntry): number | undefined => {
    const before = seen.get(entry.id);
    // The count grew while Discord's audit log was being waited on: a later delete of the entry.
    if (before && deletes(entry) > deletes(before)) return deletes(before);
    if (
      entry.at < deletedAt - logTamperLimits.auditSkewMs ||
      entry.at > deletedAt + logTamperLimits.auditSkewMs
    ) {
      return undefined;
    }
    // Written since the baseline read, or already there and written almost simultaneously.
    return before && entry.at < deletedAt - logTamperLimits.auditBaselineSkewMs ? undefined : 0;
  };

  const matching: { entry: LogTamperAuditEntry; taken: number }[] = [];
  for (const entry of current.values()) {
    if (
      entry.action !== match.action ||
      entry.channelId !== match.channelId ||
      entry.executorId === botId ||
      (match.count !== undefined && entry.count !== match.count) ||
      (match.authorId !== undefined && entry.targetId !== match.authorId)
    ) {
      continue;
    }
    const prior = deletesBefore(entry);
    if (prior === undefined) continue;
    // What an earlier delete already took is not this one's.
    const taken = Math.max(prior, claimedUpTo(guildId, entry.id, deletedAt));
    if (taken < deletes(entry)) matching.push({ entry, taken });
  }
  const [first] = matching;
  if (!first) return { reason: 'no-match' };
  // More deletes of this author's messages than the entries have deletes to give: one of them may
  // be the author's own, which the audit log never records, and nothing says which. Take what
  // there is, so the delete that resolves next is not handed it, and name nobody.
  const available = matching.reduce((sum, { entry, taken }) => sum + deletes(entry) - taken, 0);
  if (
    match.action === AuditLogEvent.MessageDelete &&
    contenders(guildId, match.channelId, match.authorId, deletedAt) > available
  ) {
    for (const { entry } of matching) claim(guildId, entry.id, deletes(entry), deletedAt);
    return { reason: 'contested' };
  }
  if (new Set(matching.map(({ entry }) => entry.executorId)).size > 1) {
    return { reason: 'ambiguous' };
  }
  if (!first.entry.executorId) return { reason: 'no-executor' };
  claim(guildId, first.entry.id, first.taken + 1, deletedAt);
  return { executorId: first.entry.executorId, reason: 'known' };
}
