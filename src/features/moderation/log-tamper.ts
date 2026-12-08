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
import { accents, card } from '../ui/index.js';
import { type MessageSnapshot, messageSnapshot } from './message-snapshots.js';
import { plainText, staffText } from './staff-text.js';

export const logTamperLimits = {
  /** How long to wait for Discord's audit log to catch up with the delete event. */
  auditDelayMs: 2_000,
  /** How many audit entries to read for a match. */
  auditLimit: 50,
  /** Audit entries may slightly predate their gateway event because the two clocks are independent. */
  auditSkewMs: 15_000,
  /** An entry already visible at event time is only this delete when it is almost simultaneous. */
  auditBaselineSkewMs: 1_000,
  /** The largest text display Discord takes. */
  maxCardLength: 4_000,
  /** How many deleted messages a bulk alert lists. */
  maxBulkDetails: 5,
  /** How much of one message's text a bulk alert shows. */
  bulkDetailLength: 120,
  /** How much of one message's text a single alert shows. */
  singleDetailLength: 3_200,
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
  /** How many messages the entry covers, for a bulk delete. */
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
  }
}

/** The text of a deleted message, and whether it was known at all. */
export interface DeletedText {
  /** False when the message was not cached, so its text is not known at all. */
  available: boolean;
  text: string;
}

/** Why the deleter is not named. */
export type DeleterReason = 'known' | 'unreadable' | 'ambiguous' | 'no-match' | 'no-executor';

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

async function defaultRoster(guild: Guild): Promise<LogTamperMember[]> {
  const members = await guild.members.fetch();
  return members.map((member) => ({
    id: member.id,
    bot: member.user.bot === true,
    administrator: member.permissions.has(PermissionFlagsBits.Administrator),
  }));
}

/** Maps a discord.js audit entry to the facts the alert matches on. */
function auditFacts(entry: {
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

/**
 * Who deleted a message, when Discord's audit log says so. A single delete names the author of the
 * deleted message, so a known author must match it; a bulk delete names no message at all. Two
 * entries that disagree about the executor leave the deleter unknown.
 */
export function resolveDeleter(
  read: LogTamperAuditRead,
  match: {
    action: AuditLogEvent;
    channelId: string;
    deletedAt: number;
    authorId?: string | undefined;
    count?: number | undefined;
    baseline: LogTamperAuditRead;
  },
): DeleterFact {
  if (!read.readable || !match.baseline.readable) return { reason: 'unreadable' };
  const known = new Set(match.baseline.entries.map((entry) => entry.id));
  const candidate = (entry: LogTamperAuditEntry) => {
    if (entry.action !== match.action) return false;
    if (entry.channelId !== match.channelId) return false;
    if (match.count !== undefined && entry.count !== match.count) return false;
    if (
      entry.at < match.deletedAt - logTamperLimits.auditSkewMs ||
      entry.at > match.deletedAt + logTamperLimits.auditSkewMs
    ) {
      return false;
    }
    return match.authorId === undefined || entry.targetId === match.authorId;
  };
  const baselineMatches = match.baseline.entries.filter(
    (entry) =>
      candidate(entry) && entry.at >= match.deletedAt - logTamperLimits.auditBaselineSkewMs,
  );
  const freshMatches = read.entries.filter((entry) => candidate(entry) && !known.has(entry.id));
  const matching = [...baselineMatches, ...freshMatches];
  if (matching.length === 0) return { reason: 'no-match' };
  const executors = new Set(matching.map((entry) => entry.executorId));
  if (executors.size === 1 && matching[0]?.executorId) {
    return { executorId: matching[0].executorId, reason: 'known' };
  }
  if (executors.size > 1) return { reason: 'ambiguous' };
  if (matching.length > 0) return { reason: 'no-executor' };
  return { reason: 'no-match' };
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
    case 'no-executor':
      return 'Unknown (the audit log entry names nobody)';
    default:
      return 'Unknown (no matching audit log entry)';
  }
}

/** The deleted text, bounded without escaping away the formatting staff need to read. */
function excerpt(text: string, limit: number): string {
  const points = Array.from(plainText(text, limit + 1));
  return points.length > limit ? `${points.slice(0, limit).join('')}…` : points.join('');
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
    `**Server:** ${staffText(facts.guildName)}`,
    `**Log route:** ${kinds} — <#${facts.channelId}>`,
    `**Deleted by:** ${deleterText(facts.deleter)}`,
    `**Deleted at:** <t:${Math.floor(facts.deletedAt / 1000)}:F>`,
  ];
}

const channelLink = (facts: AlertFacts) =>
  `[Open log channel](https://discord.com/channels/${facts.guildId}/${facts.channelId})`;

/** The DM card for one deleted message. */
export function singleAlertCard(facts: AlertFacts, content: DeletedText): ContainerBuilder {
  const lines = [
    ...header(facts, 'Log channel message deleted'),
    `**Original author:** ${facts.authorId ? who(facts.authorId) : 'Unknown (the message was not cached)'}`,
    '**Deleted content:**',
  ];
  if (!content.available) {
    lines.push('Not available (the deleted message was not cached).');
  } else if (!content.text) {
    lines.push('(no text)');
  } else {
    lines.push(excerpt(content.text, logTamperLimits.singleDetailLength));
  }
  lines.push(channelLink(facts));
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

/**
 * Tells the admins and the owner that a message was deleted from one of the server's log
 * channels. It runs whatever the message logging mode is, and whatever the ordinary message log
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
    const authorId = message.author?.id ?? snapshot?.authorId;
    const content = deletedText(message);
    if (message.partial && snapshot) {
      content.available = true;
      content.text = snapshot.content;
    }
    const deletedAt = Date.now();
    const baseline = await ports.audit(guild, AuditLogEvent.MessageDelete);
    // Discord writes the audit entry a moment after the delete reaches us.
    await sleep(logTamperLimits.auditDelayMs);
    const read = await ports.audit(guild, AuditLogEvent.MessageDelete);
    const deleter = resolveDeleter(read, {
      action: AuditLogEvent.MessageDelete,
      channelId,
      deletedAt,
      authorId,
      baseline,
    });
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
 * channels. The whole batch is one alert, not one per message.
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
    const baseline = await ports.audit(guild, AuditLogEvent.MessageBulkDelete);
    const details = [...messages.values()].map((message) => {
      const snapshot = messageSnapshot(guild.id, channelId, message.id);
      const content = deletedText(message);
      if (message.partial && snapshot) {
        content.available = true;
        content.text = snapshot.content;
      }
      return {
        authorId: message.author?.id ?? snapshot?.authorId,
        content,
      };
    });
    await sleep(logTamperLimits.auditDelayMs);
    const read = await ports.audit(guild, AuditLogEvent.MessageBulkDelete);
    const deleter = resolveDeleter(read, {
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
