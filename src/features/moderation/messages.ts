import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type ClientEvents,
  type Guild,
  MessageType,
  PermissionFlagsBits,
} from 'discord.js';
import type { ModEvent } from '../logs/events.js';
import { messageLogsMode } from '../settings/store.js';
import { recordDelete, resolveDeleter } from './log-tamper-deleter.js';
import { auditFacts, type LogTamperAuditRead } from './log-tamper-ports.js';
import {
  type LoggedAttachment,
  type MessageLogFile,
  messageLogAttachments,
  rememberMessageAttachments,
} from './message-attachments.js';
import { bindSignalRoute } from './message-audience.js';
import { logNoisyModEvent } from './message-budget.js';
import { deletedExcerpt, excerptLimit, highlightMessageEdit } from './message-diff.js';
import { type MessageSnapshot, messageSnapshot } from './message-snapshots.js';
import { isOwnBanPurge, isOwnDelete } from './own-deletes.js';

type DeletedMessage = ClientEvents['messageDelete'][0];

export const messageDeleteLogLimits = {
  auditDelayMs: 2_000,
  // An entry whose count Discord raises keeps its ID, so it sinks in the list as others are written.
  auditLimit: 50,
};

async function deletionAudit(guild: Guild): Promise<LogTamperAuditRead> {
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
    return { entries: [], readable: false };
  }
  try {
    const { entries } = await guild.fetchAuditLogs({
      type: AuditLogEvent.MessageDelete,
      limit: messageDeleteLogLimits.auditLimit,
    });
    return { readable: true, entries: [...entries.values()].map(auditFacts) };
  } catch {
    return { entries: [], readable: false };
  }
}

async function thirdPartyDeleter(
  guild: Guild,
  channelId: string,
  authorId: string,
  deletedAt: number,
): Promise<string | undefined> {
  const baseline = await deletionAudit(guild);
  if (!baseline.readable) return;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, messageDeleteLogLimits.auditDelayMs).unref?.();
  });
  const read = await deletionAudit(guild);
  const { executorId, reason } = resolveDeleter(read, {
    guildId: guild.id,
    action: AuditLogEvent.MessageDelete,
    channelId,
    authorId,
    deletedAt,
    baseline,
  });
  return reason === 'known' && executorId !== authorId ? executorId : undefined;
}

function userSnapshot(snapshot: MessageSnapshot) {
  return (
    !snapshot.bot &&
    !snapshot.system &&
    !snapshot.webhook &&
    (snapshot.type === undefined ||
      snapshot.type === MessageType.Default ||
      snapshot.type === MessageType.Reply)
  );
}

export function retainModMessageAttachments(snapshot: MessageSnapshot) {
  if (!userSnapshot(snapshot)) return;
  const guild = container.client.guilds.cache.get(snapshot.guildId);
  const destination = guild && messageRoute(guild, snapshot.channelId);
  if (destination?.mode === 'content' && destination.canUpload) {
    rememberMessageAttachments(snapshot.attachments);
  }
}

function messageRoute(guild: Guild, channelId: string) {
  const { db } = container;
  const mode = messageLogsMode(db, guild.id);
  if (mode === 'off') return;
  const route = bindSignalRoute(db, guild, channelId);
  if (!route) return;
  return {
    mode,
    get canUpload() {
      const bot = guild.members.me;
      const channel = guild.channels.cache.get(route.channelId);
      return !bot || channel?.permissionsFor(bot)?.has(PermissionFlagsBits.AttachFiles) === true;
    },
    route: {
      channelId: route.channelId,
      allowed() {
        return messageLogsMode(db, guild.id) === mode && route.allowed();
      },
    },
  };
}

function loggable(message: DeletedMessage, botId: string | undefined): boolean {
  const { author, system, type, webhookId } = message;
  if (system || webhookId || (author && (author.bot || author.system || author.id === botId))) {
    return false;
  }
  // An uncached delete can be supplemented by a raw-event snapshot.
  return (
    type === MessageType.Default || type === MessageType.Reply || (message.partial && type === null)
  );
}

function attachmentsOf(message: DeletedMessage, snapshot?: MessageSnapshot): LoggedAttachment[] {
  if (message.partial) return [...(snapshot?.attachments ?? [])];
  return Array.from(message.attachments?.values() ?? []);
}

function textFile(text: string): MessageLogFile {
  return { name: 'message-text.txt', attachment: Buffer.from(text) };
}

function withEvidence(
  event: ModEvent,
  destination: NonNullable<ReturnType<typeof messageRoute>>,
  attachments: readonly LoggedAttachment[],
  text?: string,
): ModEvent | Promise<ModEvent> {
  if (destination.mode !== 'content' || (!attachments.length && text === undefined)) return event;
  return messageLogAttachments(
    attachments,
    text === undefined ? [] : [textFile(text)],
    destination.canUpload,
  ).then((evidence) => ({ ...event, ...evidence }));
}

export function onModMessageDelete(
  message: DeletedMessage,
  snapshot: MessageSnapshot | undefined = message.guild
    ? messageSnapshot(message.guild.id, message.channelId, message.id)
    : undefined,
) {
  const { guild, channelId } = message;
  if (!guild || !loggable(message, container.client.user?.id)) return;
  if (snapshot && !userSnapshot(snapshot)) return;
  const author = message.author ?? (snapshot?.authorId ? { id: snapshot.authorId } : null);
  if (!author) return;
  if (isOwnDelete(channelId, message.id)) return;
  if (isOwnBanPurge(guild.id, author.id)) return;
  const destination = messageRoute(guild, channelId);
  if (!destination) return;
  const { mode, route } = destination;
  const rawContent = (message.partial ? snapshot?.content : message.content) ?? '';
  const text = mode === 'content' && rawContent ? deletedExcerpt(rawContent) : undefined;
  const deletedAt = Date.now();
  // Seen before the budget or any wait, so a delete that is never logged still counts.
  const settle = recordDelete(guild.id, channelId, author.id, deletedAt);
  const canReadAudit = guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog) === true;
  const build = (deleterId?: string) =>
    withEvidence(
      {
        type: 'message_deleted',
        guildId: guild.id,
        channelId,
        messageId: message.id,
        authorId: author.id,
        deleterId,
        text,
      },
      destination,
      attachmentsOf(message, snapshot),
      rawContent.length > excerptLimit ? rawContent : undefined,
    );
  if (!canReadAudit) {
    settle();
    return logNoisyModEvent(guild.id, () => build(), { route });
  }
  return logNoisyModEvent(guild.id, build, {
    route,
    // The audit lookup waits on Discord, so it does not hold one of the server's send slots.
    prepare: async () => {
      try {
        return await thirdPartyDeleter(guild, channelId, author.id, deletedAt);
      } finally {
        settle();
      }
    },
  });
}

export function onModMessageBulkDelete(...[messages, channel]: ClientEvents['messageDeleteBulk']) {
  const { guild, id } = channel;
  const destination = messageRoute(guild, id);
  if (!destination) return;
  const botId = container.client.user?.id;
  let count = 0;
  const details: string[] = [];
  const attachments: LoggedAttachment[] = [];
  for (const message of messages.values()) {
    // A purge marks each message by ID, so its deletes are skipped even when uncached.
    if (isOwnDelete(id, message.id)) continue;
    const snapshot = messageSnapshot(guild.id, id, message.id);
    if (!loggable(message, botId) || (snapshot && !userSnapshot(snapshot))) continue;
    const authorId = message.author?.id ?? snapshot?.authorId;
    if (authorId && isOwnBanPurge(guild.id, authorId)) continue;
    count++;
    if (destination.mode !== 'content') continue;
    const text = message.partial ? snapshot?.content : message.content;
    const files = attachmentsOf(message, snapshot);
    if (!authorId && !text && !files.length) continue;
    details.push(
      `Message ${message.id} | Author ${authorId ?? 'unknown'}\n${text || '(no text)'}${files.length ? `\nAttachments: ${files.map(({ name }) => name).join(', ')}` : ''}`,
    );
    attachments.push(...files);
  }
  if (count === 0) return;
  return logNoisyModEvent(
    guild.id,
    () =>
      withEvidence(
        { type: 'messages_bulk_deleted', channelId: id, count },
        destination,
        attachments,
        details.length ? details.join('\n\n') : undefined,
      ),
    { route: destination.route },
  );
}

export function onModMessageUpdate(...[previous, current]: ClientEvents['messageUpdate']) {
  const { guild, channelId } = current;
  if (!guild || previous.partial || current.partial) return;
  const botId = container.client.user?.id;
  if (!loggable(previous, botId) || !loggable(current, botId)) return;
  const destination = messageRoute(guild, channelId);
  if (destination?.mode !== 'content') return;
  const beforeFiles = attachmentsOf(previous);
  const afterFiles = attachmentsOf(current);
  const removed = beforeFiles.filter((file) => !afterFiles.some(({ id }) => file.id === id));
  const added = afterFiles.filter((file) => !beforeFiles.some(({ id }) => file.id === id));
  const textChanged = previous.content !== current.content;
  if (!textChanged && !removed.length && !added.length) return;
  return logNoisyModEvent(
    guild.id,
    () => {
      const { before, after } = highlightMessageEdit(previous.content, current.content);
      const fullText =
        previous.content.length > excerptLimit || current.content.length > excerptLimit
          ? `Before\n${previous.content}\n\nAfter\n${current.content}`
          : undefined;
      return withEvidence(
        {
          type: 'message_edited',
          guildId: guild.id,
          channelId,
          messageId: current.id,
          authorId: current.author.id,
          before,
          after,
          removed: removed.map(({ name }) => name),
          added: added.map(({ name }) => name),
        },
        destination,
        [...removed, ...added],
        fullText,
      );
    },
    { route: destination.route },
  );
}
