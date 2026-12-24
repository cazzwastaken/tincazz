import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type ClientEvents,
  type ContainerBuilder,
  type Guild,
  PermissionFlagsBits,
} from 'discord.js';
import type { LogKind } from '../logs/config.js';
import { accents, card, serverName } from '../ui/index.js';
import {
  bulkAlertCard,
  channelLink,
  clip,
  type DeletedText,
  deletedText,
  deleterText,
  excerpt,
  singleAlertCard,
  who,
} from './log-tamper-cards.js';
import { type DeleterFact, deletes, recordDelete, resolveDeleter } from './log-tamper-deleter.js';
import {
  type LogTamperAuditRead,
  type LogTamperDestination,
  type LogTamperMember,
  type LogTamperPorts,
  logTamperLimits,
  tamperPorts,
} from './log-tamper-ports.js';
import { type MessageSnapshot, messageSnapshot } from './message-snapshots.js';
import { plainText } from './staff-text.js';

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

/**
 * Whether a roster member who is not in the member cache has lost Administrator since the roster
 * was read: none of the roles they had still grants it (edited or deleted since). A role taken from
 * them puts them in the cache, where their own permissions are read instead.
 */
function lostAdministrator(guild: Guild, member: LogTamperMember): boolean {
  if (member.roleIds === undefined || member.id === guild.ownerId) return false;
  return !member.roleIds.some((id) =>
    guild.roles.cache.get(id)?.permissions.has(PermissionFlagsBits.Administrator),
  );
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
    if (!current && lostAdministrator(guild, member)) continue;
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

declare module '@sapphire/pieces' {
  interface Container {
    /** Servers alerted within the last window, with the deletions waiting for a summary. */
    logTamperBursts?: Map<string, Burst>;
  }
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
