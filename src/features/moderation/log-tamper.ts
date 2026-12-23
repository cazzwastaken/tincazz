import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type ClientEvents,
  ComponentType,
  type ContainerBuilder,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { type LogKind, logKinds } from '../logs/config.js';
import { logChannelId } from '../settings/store.js';
import { accents, card, serverName } from '../ui/index.js';
import { type MessageSnapshot, messageSnapshot } from './message-snapshots.js';
import { plainText } from './staff-text.js';

export const logTamperLimits = {
  /** How long to wait for Discord's audit log to catch up with the delete event. */
  auditDelayMs: 2_000,
  /** How many audit entries to read for a match. */
  auditLimit: 50,
  /** Audit entries may slightly predate their gateway event because the two clocks are independent. */
  auditSkewMs: 15_000,
  /** An entry already visible at event time is only this delete when it is almost simultaneous. */
  auditBaselineSkewMs: 1_000,
  /** How long an attributed audit entry is remembered, so a second delete cannot take it again. */
  claimTtlMs: 5 * 60_000,
  /** How many attributed audit entries one server remembers at once. */
  maxClaims: 200,
  /** Deletes of one author's messages in a channel this close together share one audit entry. */
  contentionWindowMs: 2_000,
  /**
   * How long a server's admin roster is reused: one log message deleted after another would
   * otherwise fetch every member of a large server each time.
   */
  rosterTtlMs: 60_000,
  /** How many recent deletes are remembered per server, channel and author. */
  maxRecentDeletes: 100,
  /** The largest text display Discord takes. */
  maxCardLength: 4_000,
  /** How many deleted messages a bulk alert lists. */
  maxBulkDetails: 5,
  /** How much of one message's text a bulk alert shows. */
  bulkDetailLength: 120,
  /** How much of one message's text a single alert shows. */
  singleDetailLength: 3_200,
  /**
   * After a server's alert, later deletions are collected this long into one summary; a burst
   * that goes on gets a summary per window.
   */
  burstWindowMs: 30_000,
  /** How many deleted messages a summary shows the text of. */
  maxSummarySamples: 3,
  /** How many original authors a summary tracks by ID; the rest are only counted. */
  maxSummaryAuthors: 10,
  /** How many deleters a summary names. */
  maxSummaryDeleters: 5,
};

/** One configured log destination of a server. */
export interface LogTamperDestination {
  kind: LogKind;
  channelId: string;
}

/** One member of the roster, as the alert needs them. */
export interface LogTamperMember {
  id: string;
  /** Bots and apps are never told about a deletion. */
  bot: boolean;
  /** Whether the member holds Administrator, which grants every channel on its own. */
  administrator: boolean;
}

/** One audit log entry, reduced to what the alert matches on. */
export interface LogTamperAuditEntry {
  id: string;
  action: AuditLogEvent;
  executorId: string | null;
  /** When the entry was written, in epoch milliseconds. */
  at: number;
  /** The channel the delete happened in. */
  channelId?: string | undefined;
  /** The author of the deleted message, for a single delete. */
  targetId?: string | null;
  /**
   * How many messages the entry covers: a bulk delete's size or, for a single delete, how many of
   * one author's messages the executor has deleted in the channel so far. Discord raises that
   * count on the same entry, keeping its ID and time, instead of writing a new entry.
   */
  count?: number | undefined;
}

/** The audit entries of a server, and whether they could be read at all. */
export interface LogTamperAuditRead {
  entries: LogTamperAuditEntry[];
  /** False when the bot may not read the audit log, or the read failed. */
  readable: boolean;
}

/**
 * Everything the alert needs from Discord. The default implementation reads the server's settings
 * and calls Discord; a test replaces one part at a time.
 */
export interface LogTamperPorts {
  /** Every configured log destination of the server, with the route it carries. */
  destinations(guildId: string): LogTamperDestination[];
  /** The whole roster of the server, fetched over REST rather than read from the cache. */
  roster(guild: Guild): Promise<LogTamperMember[]>;
  /** The recent audit entries of the server. */
  audit(guild: Guild, type: AuditLogEvent): Promise<LogTamperAuditRead>;
  /** Sends one DM card. It must never ping. */
  sendDm(userId: string, alert: ContainerBuilder): Promise<void>;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** The parts of the alert's Discord access a test replaces. */
    logTamperPorts?: Partial<LogTamperPorts>;
    /** Audit entries already attributed to a delete event, by server and entry ID. */
    moderationDeleteClaims?: Map<string, Map<string, DeleteClaim>>;
    /** When recent deletes happened, by server, channel and author. */
    moderationRecentDeletes?: Map<string, RecentDelete[]>;
    /** Each server's roster as last fetched for an alert, with when. */
    logTamperRosters?: Map<string, { at: number; members: LogTamperMember[] }>;
    /** Roster fetches in flight, so alerts that overlap share one. */
    logTamperRosterFetches?: Map<string, Promise<LogTamperMember[]>>;
    /** Servers alerted within the last window, with the deletions waiting for a summary. */
    logTamperBursts?: Map<string, Burst>;
  }
}

/** The text of a deleted message, and whether it was known at all. */
export interface DeletedText {
  /** False when the message was not cached, so its text is not known at all. */
  available: boolean;
  text: string;
}

/** Why the deleter is not named. */
export type DeleterReason =
  'known' | 'unreadable' | 'ambiguous' | 'contested' | 'no-match' | 'no-executor';

export interface DeleterFact {
  executorId?: string | undefined;
  reason: DeleterReason;
}

function defaultDestinations(guildId: string): LogTamperDestination[] {
  const destinations: LogTamperDestination[] = [];
  for (const kind of logKinds) {
    const channelId = logChannelId(container.db, guildId, kind);
    if (channelId) destinations.push({ kind, channelId });
  }
  return destinations;
}

/** The server's human administrators for an alert, fetched at most once per `rosterTtlMs`. */
export async function cachedRoster(
  guild: Pick<Guild, 'id' | 'members'>,
  now = Date.now(),
): Promise<LogTamperMember[]> {
  container.logTamperRosters ??= new Map();
  const rosters = container.logTamperRosters;
  for (const [id, entry] of rosters) {
    if (now - entry.at >= logTamperLimits.rosterTtlMs) rosters.delete(id);
  }
  const saved = rosters.get(guild.id);
  if (saved) return saved.members;
  container.logTamperRosterFetches ??= new Map();
  const fetches = container.logTamperRosterFetches;
  let fetching = fetches.get(guild.id);
  if (!fetching) {
    // A failure is not kept: the next alert fetches again.
    fetching = fetchAdmins(guild)
      .then((members) => {
        rosters.set(guild.id, { at: now, members });
        return members;
      })
      .finally(() => fetches.delete(guild.id));
    fetches.set(guild.id, fetching);
  }
  return fetching;
}

async function fetchAdmins(guild: Pick<Guild, 'members'>): Promise<LogTamperMember[]> {
  // Only human administrators are ever alerted, so only they are kept, not the whole server.
  const members: LogTamperMember[] = [];
  for (const member of (await guild.members.fetch()).values()) {
    if (member.user.bot !== true && member.permissions.has(PermissionFlagsBits.Administrator)) {
      members.push({ id: member.id, bot: false, administrator: true });
    }
  }
  return members;
}

const defaultRoster = (guild: Guild) => cachedRoster(guild);

/** Maps a discord.js audit entry to the facts the alert matches on. */
export function auditFacts(entry: {
  id: string;
  action: AuditLogEvent;
  executorId: string | null;
  createdTimestamp: number;
  targetId: string | null;
  extra: unknown;
}): LogTamperAuditEntry {
  const extra = entry.extra as { channel?: { id?: string }; count?: number } | null;
  const bulk = entry.action === AuditLogEvent.MessageBulkDelete;
  return {
    id: entry.id,
    action: entry.action,
    executorId: entry.executorId,
    at: entry.createdTimestamp,
    // Discord sends the channel as the target of a bulk delete, and as an option of a single one.
    channelId: bulk ? (entry.targetId ?? undefined) : extra?.channel?.id,
    targetId: bulk ? undefined : entry.targetId,
    count: extra?.count,
  };
}

async function defaultAudit(guild: Guild, type: AuditLogEvent): Promise<LogTamperAuditRead> {
  // Without View Audit Log there is no evidence to read, and the bot must not pretend otherwise.
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
    return { entries: [], readable: false };
  }
  try {
    const { entries } = await guild.fetchAuditLogs({ type, limit: logTamperLimits.auditLimit });
    return { entries: [...entries.values()].map(auditFacts), readable: true };
  } catch {
    return { entries: [], readable: false };
  }
}

async function defaultSendDm(userId: string, alert: ContainerBuilder): Promise<void> {
  await container.client.users.send(userId, {
    components: [alert],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressEmbeds,
    allowedMentions: { parse: [], repliedUser: false },
  });
}

/** The ports in use: the real ones, with the parts a test replaces on top. */
function tamperPorts(): LogTamperPorts {
  const overrides = container.logTamperPorts;
  return {
    destinations: overrides?.destinations ?? defaultDestinations,
    roster: overrides?.roster ?? defaultRoster,
    audit: overrides?.audit ?? defaultAudit,
    sendDm: overrides?.sendDm ?? defaultSendDm,
  };
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

/** The text of every text display in a component tree, which is what a card is made of. */
function cardText(components: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const record = node as { type?: unknown; content?: unknown; components?: unknown };
    if (record.type === ComponentType.TextDisplay && typeof record.content === 'string') {
      parts.push(record.content);
    }
    if (record.components !== undefined) walk(record.components);
  };
  walk(components);
  return parts.join('\n');
}

/** The text of a deleted message: its own content, or the text of the card it carried. */
export function deletedText(message: {
  content?: string | null | undefined;
  components?: unknown;
  partial?: boolean | undefined;
}): DeletedText {
  const content = typeof message.content === 'string' ? message.content : '';
  const card = cardText(message.components);
  const text = [content, card]
    .filter((part) => part.trim() !== '')
    .join('\n')
    .trim();
  if (!text) return { available: message.partial !== true, text: '' };
  return { available: true, text };
}

/** How many deletes of one author's messages an audit entry stands for. */
function deletes(entry: LogTamperAuditEntry): number {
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

const who = (userId: string) => `<@${userId}>`;

function deleterText(fact: DeleterFact): string {
  switch (fact.reason) {
    case 'known':
      return fact.executorId ? who(fact.executorId) : 'Unknown';
    case 'unreadable':
      return "Unknown (Tincazz cannot read this server's audit log)";
    case 'ambiguous':
      return 'Unknown (the audit log names more than one person)';
    case 'contested':
      return 'Unknown (the audit log cannot tell this delete from another by the same author)';
    case 'no-executor':
      return 'Unknown (the audit log entry names nobody)';
    default:
      return 'Unknown (no matching audit log entry)';
  }
}

const fenceOpen = '```\n';
const fenceClose = '\n```';

/**
 * The deleted text as a code block: shown as typed, so nothing in it renders (a forged heading,
 * `**Deleted by:**` line, mention or masked link would otherwise read as the bot's own words in a
 * DM to every admin). A zero-width space follows every backtick, so no run of them can close the
 * fence. Cut to `limit` code points, and short enough that the whole block takes at most `room`
 * UTF-16 units, so the text is cut rather than the card's closing fence and link.
 */
function excerpt(text: string, limit: number, room = Number.POSITIVE_INFINITY): string {
  const points = Array.from(plainText(text, limit + 1));
  const space = room - fenceOpen.length - fenceClose.length - 1;
  let body = '';
  let cut = points.length > limit;
  for (const [index, point] of points.entries()) {
    const shown = point === '`' ? '`\u200B' : point;
    if (index >= limit || body.length + shown.length > space) {
      cut = true;
      break;
    }
    body += shown;
  }
  return `${fenceOpen}${body}${cut ? '…' : ''}${fenceClose}`;
}

function clip(text: string): string {
  if (text.length <= logTamperLimits.maxCardLength) return text;
  const cutoff = logTamperLimits.maxCardLength - 1;
  const last = text.charCodeAt(cutoff - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? cutoff - 1 : cutoff;
  return `${text.slice(0, end)}…`;
}

interface AlertFacts {
  guildId: string;
  guildName: string;
  destinations: LogTamperDestination[];
  channelId: string;
  authorId?: string | undefined;
  deleter: DeleterFact;
  deletedAt: number;
}

function header(facts: AlertFacts, title: string): string[] {
  const kinds = facts.destinations
    .map(({ kind }) => kind)
    .sort()
    .join(', ');
  return [
    `### ${title}`,
    `**Server:** ${serverName(facts.guildName)}`,
    `**Log route:** ${kinds} — <#${facts.channelId}>`,
    `**Deleted by:** ${deleterText(facts.deleter)}`,
    `**Deleted at:** <t:${Math.floor(facts.deletedAt / 1000)}:F>`,
  ];
}

const channelLink = (facts: Pick<AlertFacts, 'guildId' | 'channelId'>) =>
  `[Open log channel](https://discord.com/channels/${facts.guildId}/${facts.channelId})`;

/** The DM card for one deleted message. */
export function singleAlertCard(facts: AlertFacts, content: DeletedText): ContainerBuilder {
  const lines = [
    ...header(facts, 'Log channel message deleted'),
    `**Original author:** ${facts.authorId ? who(facts.authorId) : 'Unknown (the message was not cached)'}`,
    '**Deleted content:**',
  ];
  const link = channelLink(facts);
  if (!content.available) {
    lines.push('Not available (the deleted message was not cached).');
  } else if (!content.text) {
    lines.push('(no text)');
  } else {
    // what the rest of the card leaves, with the line breaks around the excerpt
    const room = logTamperLimits.maxCardLength - lines.join('\n').length - link.length - 2;
    lines.push(excerpt(content.text, logTamperLimits.singleDetailLength, room));
  }
  lines.push(link);
  return card(accents.error, clip(lines.join('\n')));
}

/** The DM card for a bulk deletion: one alert for the whole batch. */
export function bulkAlertCard(
  facts: AlertFacts,
  count: number,
  details: { authorId?: string | undefined; content: DeletedText }[],
): ContainerBuilder {
  const lines = [
    ...header(facts, 'Log channel messages deleted'),
    `**Messages deleted:** ${count}`,
  ];
  const shown = details.slice(0, logTamperLimits.maxBulkDetails);
  if (shown.length > 0) {
    lines.push(`**Deleted content (showing ${shown.length} of ${count}):**`);
    for (const [index, detail] of shown.entries()) {
      const author = detail.authorId ? who(detail.authorId) : 'author unknown';
      const text = !detail.content.available
        ? 'not available'
        : detail.content.text
          ? excerpt(detail.content.text, logTamperLimits.bulkDetailLength)
          : '(no text)';
      lines.push(`**${index + 1}.** ${author}\n${text}`);
    }
  }
  lines.push(channelLink(facts));
  return card(accents.error, clip(lines.join('\n')));
}

/** The admins and the owner of the server: the people who can act on a deleted log. */
async function recipientsOf(ports: LogTamperPorts, guild: Guild): Promise<string[]> {
  const recipients = new Set<string>();
  let members: LogTamperMember[] = [];
  try {
    members = await ports.roster(guild);
  } catch {
    // A roster that cannot be read still leaves the owner to be told.
    members = [];
    container.logger.warn(`Could not read the roster of ${guild.id} for a log deletion alert`);
  }
  const botId = container.client.user?.id;
  for (const member of members) {
    if (member.bot || member.id === botId) continue;
    if (!member.administrator) continue;
    // The roster can be a minute old: someone demoted since must not get the deleted log's text.
    const current = guild.members.cache.get(member.id);
    if (current && !current.permissions.has(PermissionFlagsBits.Administrator)) continue;
    recipients.add(member.id);
  }
  // The owner is told even when the roster does not hold them.
  if (guild.ownerId) recipients.add(guild.ownerId);
  return [...recipients];
}

/** Sends the alert to every recipient. A DM that fails never stops the others. */
async function deliver(
  ports: LogTamperPorts,
  guild: Guild,
  alert: ContainerBuilder,
): Promise<void> {
  const recipients = await recipientsOf(ports, guild);
  await Promise.all(
    recipients.map(async (userId) => {
      try {
        await ports.sendDm(userId, alert);
      } catch {
        // A closed DM is the recipient's business, not the alert's.
        container.logger.warn(`Could not DM a log deletion alert to ${userId}`);
      }
    }),
  );
}

/** One deleted message as an alert shows it. */
interface Detail {
  authorId?: string | undefined;
  content: DeletedText;
}

/** The deletions waiting for a server's next summary. */
interface PendingSummary {
  count: number;
  /** Which audit entry types can name who deleted them. */
  single: boolean;
  bulk: boolean;
  firstAt: number;
  lastAt: number;
  channels: Map<string, { count: number; kinds: LogKind[] }>;
  authors: Map<string, number>;
  /** Messages of an unknown author, or of one past `maxSummaryAuthors`. */
  otherAuthors: number;
  samples: Detail[];
}

/** A server's deletions from its first alert until a window passes without any. */
interface Burst {
  startedAt: number;
  /** Every deleted message since the burst began, the first alert's included. */
  total: number;
  /** The message delete audit entries as they were when the burst began. */
  baseline?: Promise<LogTamperAuditRead>;
  pending: PendingSummary;
  timer?: NodeJS.Timeout;
}

const emptySummary = (): PendingSummary => ({
  count: 0,
  single: false,
  bulk: false,
  firstAt: 0,
  lastAt: 0,
  channels: new Map(),
  authors: new Map(),
  otherAuthors: 0,
  samples: [],
});

/** Adds deletions to the next summary, keeping only counts and a few short samples. */
function collect(
  pending: PendingSummary,
  channelId: string,
  kinds: LogKind[],
  at: number,
  details: Detail[],
): void {
  if (pending.count === 0) pending.firstAt = at;
  pending.lastAt = at;
  pending.count += details.length;
  const channel = pending.channels.get(channelId) ?? { count: 0, kinds };
  channel.count += details.length;
  pending.channels.set(channelId, channel);
  for (const { authorId, content } of details) {
    const seen = authorId ? pending.authors.get(authorId) : undefined;
    if (authorId && (seen || pending.authors.size < logTamperLimits.maxSummaryAuthors)) {
      pending.authors.set(authorId, (seen ?? 0) + 1);
    } else {
      pending.otherAuthors++;
    }
    if (pending.samples.length < logTamperLimits.maxSummarySamples && content.text) {
      const text = plainText(content.text, logTamperLimits.bulkDetailLength + 1);
      pending.samples.push({ authorId, content: { available: true, text } });
    }
  }
}

/**
 * The server's open burst, which takes this deletion into its next summary, or a new one, whose
 * first deletion the caller alerts at once. It runs before anything is awaited, so every
 * deletion is counted whatever happens to the lookups.
 */
function joinBurst(
  guild: Guild,
  channelId: string,
  destinations: LogTamperDestination[],
  at: number,
  details: Detail[],
): { burst: Burst; held: boolean } {
  container.logTamperBursts ??= new Map();
  const open = container.logTamperBursts.get(guild.id);
  if (open) {
    open.total += details.length;
    const kinds = destinations.map(({ kind }) => kind);
    collect(open.pending, channelId, kinds, at, details);
    return { burst: open, held: true };
  }
  const burst: Burst = { startedAt: at, total: details.length, pending: emptySummary() };
  container.logTamperBursts.set(guild.id, burst);
  armBurst(guild, burst);
  return { burst, held: false };
}

/** Ends the burst's window: a summary of what it collected and another window, or nothing. */
function armBurst(guild: Guild, burst: Burst): void {
  burst.timer = setTimeout(() => {
    const { pending } = burst;
    if (pending.count === 0) {
      container.logTamperBursts?.delete(guild.id);
      return;
    }
    burst.pending = emptySummary();
    armBurst(guild, burst);
    void sendSummary(guild, burst, pending, burst.total).catch(() => {
      container.logger.warn('Could not send a log channel deletion summary');
    });
  }, logTamperLimits.burstWindowMs);
  burst.timer.unref?.();
}

/** The audit read, with a failure as an unreadable log. */
const readAudit = (ports: LogTamperPorts, guild: Guild, type: AuditLogEvent) =>
  ports.audit(guild, type).catch((): LogTamperAuditRead => ({ entries: [], readable: false }));

/**
 * Who the audit log shows deleting in the summary's channels since the burst began: one read per
 * summary instead of two per deleted message. It names no single deletion's deleter.
 */
async function summaryDeleters(
  ports: LogTamperPorts,
  guild: Guild,
  burst: Burst,
  pending: PendingSummary,
): Promise<string> {
  // Discord writes the audit entry a moment after the delete reaches us.
  await sleep(logTamperLimits.auditDelayMs);
  const botId = container.client.user?.id;
  const executors = new Set<string>();
  let readable = true;
  const types = [
    ...(pending.single ? [AuditLogEvent.MessageDelete] : []),
    ...(pending.bulk ? [AuditLogEvent.MessageBulkDelete] : []),
  ];
  for (const type of types) {
    const single = type === AuditLogEvent.MessageDelete;
    const baseline = single ? await burst.baseline : undefined;
    const read = await readAudit(ports, guild, type);
    if (!read.readable || baseline?.readable === false) {
      readable = false;
      continue;
    }
    const before = new Map(baseline?.entries.map((entry) => [entry.id, entry] as const));
    for (const entry of read.entries) {
      const { executorId, channelId } = entry;
      if (!executorId || executorId === botId || entry.action !== type) continue;
      if (!channelId || !pending.channels.has(channelId)) continue;
      // With every author known, an entry about anyone else is not about these messages.
      if (single && pending.otherAuthors === 0 && !pending.authors.has(entry.targetId ?? '')) {
        continue;
      }
      const old = before.get(entry.id);
      const fresh = old
        ? deletes(entry) > deletes(old)
        : entry.at >= burst.startedAt - logTamperLimits.auditSkewMs;
      if (fresh) executors.add(executorId);
    }
  }
  const named = [...executors].slice(0, logTamperLimits.maxSummaryDeleters).map(who);
  const more = executors.size - named.length;
  if (named.length > 0) return `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return deleterText({ reason: readable ? 'no-match' : 'unreadable' });
}

/** The DM card for everything a window collected. */
function summaryCard(
  guild: Guild,
  pending: PendingSummary,
  total: number,
  deleters: string,
): ContainerBuilder {
  const stamp = (at: number) => `<t:${Math.floor(at / 1000)}:T>`;
  const authors = [...pending.authors].map(([id, count]) => `${who(id)} (${count})`);
  if (pending.otherAuthors > 0) authors.push(`unknown or others (${pending.otherAuthors})`);
  const lines = [
    '### More log channel messages deleted',
    `**Server:** ${serverName(guild.name)}`,
    `**Messages deleted:** ${pending.count} since the last alert (${total} since the first)`,
    `**Between:** ${stamp(pending.firstAt)} and ${stamp(pending.lastAt)}`,
    ...[...pending.channels].map(([channelId, { count, kinds }]) => {
      const link = channelLink({ guildId: guild.id, channelId });
      return `**Log route:** ${kinds.sort().join(', ')} — <#${channelId}>: ${count} — ${link}`;
    }),
    `**Audit log shows deletions by:** ${deleters}`,
    `**Original authors:** ${authors.join(', ')}`,
  ];
  if (pending.samples.length > 0) {
    lines.push(`**Deleted content (showing ${pending.samples.length} of ${pending.count}):**`);
    for (const { authorId, content } of pending.samples) {
      lines.push(
        `${authorId ? who(authorId) : 'Author unknown'}\n${excerpt(content.text, logTamperLimits.bulkDetailLength)}`,
      );
    }
  }
  return card(accents.error, clip(lines.join('\n')));
}

async function sendSummary(
  guild: Guild,
  burst: Burst,
  pending: PendingSummary,
  total: number,
): Promise<void> {
  const ports = tamperPorts();
  const deleters = await summaryDeleters(ports, guild, burst, pending);
  await deliver(ports, guild, summaryCard(guild, pending, total, deleters));
}

/** A deleted message as the alerts show it, from the event and what was cached of it. */
function detailOf(
  message: ClientEvents['messageDelete'][0],
  snapshot: MessageSnapshot | undefined,
): Detail {
  const content = deletedText(message);
  if (message.partial && snapshot) {
    content.available = true;
    content.text = snapshot.content;
  }
  return { authorId: message.author?.id ?? snapshot?.authorId, content };
}

/**
 * Tells the admins and the owner that a message was deleted from one of the server's log
 * channels: at once, or in the next summary when the server was just alerted. It runs whatever the message logging mode is, and whatever the ordinary message log
 * filters would say: the log channel itself is the thing that matters here.
 */
export async function onLogMessageDelete(
  message: ClientEvents['messageDelete'][0],
  snapshot: MessageSnapshot | undefined = message.guild
    ? messageSnapshot(message.guild.id, message.channelId, message.id)
    : undefined,
): Promise<void> {
  try {
    const guild = message.guild;
    if (!guild) return;
    const ports = tamperPorts();
    const channelId = message.channelId;
    const destinations = ports
      .destinations(guild.id)
      .filter(({ channelId: id }) => id === channelId);
    if (destinations.length === 0) return;
    const detail = detailOf(message, snapshot);
    const { authorId, content } = detail;
    const deletedAt = Date.now();
    // A delete held for the summary is never settled: it may have been a moderator's.
    const settle = recordDelete(guild.id, channelId, authorId, deletedAt);
    const { burst, held } = joinBurst(guild, channelId, destinations, deletedAt, [detail]);
    if (held) {
      burst.pending.single = true;
      burst.baseline ??= readAudit(ports, guild, AuditLogEvent.MessageDelete);
      return;
    }
    let deleter: DeleterFact;
    try {
      burst.baseline = readAudit(ports, guild, AuditLogEvent.MessageDelete);
      const baseline = await burst.baseline;
      // Discord writes the audit entry a moment after the delete reaches us.
      await sleep(logTamperLimits.auditDelayMs);
      const read = await ports.audit(guild, AuditLogEvent.MessageDelete);
      deleter = resolveDeleter(read, {
        guildId: guild.id,
        action: AuditLogEvent.MessageDelete,
        channelId,
        deletedAt,
        authorId,
        baseline,
      });
    } finally {
      settle();
    }
    const alert = singleAlertCard(
      {
        guildId: guild.id,
        guildName: guild.name,
        destinations,
        channelId,
        authorId,
        deleter,
        deletedAt,
      },
      content,
    );
    await deliver(ports, guild, alert);
  } catch {
    // A failed alert never breaks the delete listener, and says nothing about the message.
    container.logger.warn('Could not send a log channel deletion alert');
  }
}

/**
 * Tells the admins and the owner that a batch of messages was deleted from one of the server's log
 * channels. The whole batch is one alert, not one per message, or part of the next summary.
 */
export async function onLogMessageBulkDelete(
  messages: ClientEvents['messageDeleteBulk'][0],
  channel: ClientEvents['messageDeleteBulk'][1],
): Promise<void> {
  try {
    const guild = channel.guild;
    if (!guild) return;
    const ports = tamperPorts();
    const channelId = channel.id;
    const destinations = ports
      .destinations(guild.id)
      .filter(({ channelId: id }) => id === channelId);
    if (destinations.length === 0) return;
    const deletedAt = Date.now();
    const details = [...messages.values()].map((message) =>
      detailOf(message, messageSnapshot(guild.id, channelId, message.id)),
    );
    const { burst, held } = joinBurst(guild, channelId, destinations, deletedAt, details);
    if (held) {
      burst.pending.bulk = true;
      return;
    }
    const baseline = await ports.audit(guild, AuditLogEvent.MessageBulkDelete);
    await sleep(logTamperLimits.auditDelayMs);
    const read = await ports.audit(guild, AuditLogEvent.MessageBulkDelete);
    const deleter = resolveDeleter(read, {
      guildId: guild.id,
      action: AuditLogEvent.MessageBulkDelete,
      channelId,
      deletedAt,
      count: details.length,
      baseline,
    });
    const alert = bulkAlertCard(
      {
        guildId: guild.id,
        guildName: guild.name,
        destinations,
        channelId,
        deleter,
        deletedAt,
      },
      details.length,
      details,
    );
    await deliver(ports, guild, alert);
  } catch {
    container.logger.warn('Could not send a log channel bulk deletion alert');
  }
}
