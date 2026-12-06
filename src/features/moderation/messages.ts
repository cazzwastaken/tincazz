import { container } from '@sapphire/framework';
import { type ClientEvents, type Guild, MessageType } from 'discord.js';
import { messageLogsMode } from '../settings/store.js';
import { bindSignalRoute } from './message-audience.js';
import { logNoisyModEvent } from './message-budget.js';
import { highlightMessageEdit, safeMessageExcerpt } from './message-diff.js';
import { type MessageSnapshot, messageSnapshot } from './message-snapshots.js';
import { isOwnBanPurge, isOwnDelete } from './own-deletes.js';

type DeletedMessage = ClientEvents['messageDelete'][0];

function messageRoute(guild: Guild, channelId: string) {
  const { db } = container;
  const mode = messageLogsMode(db, guild.id);
  if (mode === 'off') return;
  const route = bindSignalRoute(db, guild, channelId);
  if (!route) return;
  return {
    mode,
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
  // A partial delete has no author or type. It can give us metadata, never a snippet.
  return (
    type === MessageType.Default || type === MessageType.Reply || (message.partial && type === null)
  );
}

function snippet(text: string): string {
  // Inline code renders Markdown as text. Remove links and neutralize its delimiter and mentions.
  const safe = safeMessageExcerpt(text);
  return safe === '(no text)' ? safe : `\`${safe}\``;
}

export function onModMessageDelete(
  message: DeletedMessage,
  snapshot: MessageSnapshot | undefined = message.guild
    ? messageSnapshot(message.guild.id, message.channelId, message.id)
    : undefined,
) {
  const { guild, channelId } = message;
  if (!guild || !loggable(message, container.client.user?.id)) return;
  if (
    snapshot &&
    (snapshot.bot ||
      snapshot.system ||
      snapshot.webhook ||
      (snapshot.type !== undefined &&
        snapshot.type !== MessageType.Default &&
        snapshot.type !== MessageType.Reply))
  )
    return;
  const author = message.author ?? (snapshot?.authorId ? { id: snapshot.authorId } : null);
  if (!author) return;
  if (isOwnDelete(channelId, message.id)) return;
  if (author && isOwnBanPurge(guild.id, author.id)) return;
  const destination = messageRoute(guild, channelId);
  if (!destination) return;
  const { mode, route } = destination;
  const rawContent = message.partial ? snapshot?.content : message.content;
  const text = mode === 'content' && rawContent ? snippet(rawContent) : undefined;
  // Stay quiet about deletes with neither an author nor text: IDs alone tell staff nothing.
  if (!author && !text) return;
  return logNoisyModEvent(
    guild.id,
    () => ({
      type: 'message_deleted',
      guildId: guild.id,
      channelId,
      messageId: message.id,
      authorId: author?.id,
      text,
    }),
    { route },
  );
}

export function onModMessageBulkDelete(...[messages, channel]: ClientEvents['messageDeleteBulk']) {
  const { guild, id } = channel;
  const destination = messageRoute(guild, id);
  if (!destination) return;
  const botId = container.client.user?.id;
  let count = 0;
  for (const message of messages.values()) {
    // A purge marks each message by ID, so its deletes are skipped even when uncached.
    if (isOwnDelete(id, message.id)) continue;
    // An uncached message has no author, so a ban purge can only be subtracted when cached.
    if (message.author && isOwnBanPurge(guild.id, message.author.id)) continue;
    if (loggable(message, botId)) count++;
  }
  if (count === 0) return;
  return logNoisyModEvent(
    guild.id,
    () => ({ type: 'messages_bulk_deleted', channelId: id, count }),
    { route: destination.route },
  );
}

export function onModMessageUpdate(...[previous, current]: ClientEvents['messageUpdate']) {
  const { guild, channelId } = current;
  if (!guild || previous.partial || current.partial || previous.content === current.content) return;
  const botId = container.client.user?.id;
  if (!loggable(previous, botId) || !loggable(current, botId)) return;
  // An edit without its text is noise, so only content mode logs edits.
  const destination = messageRoute(guild, channelId);
  if (destination?.mode !== 'content') return;
  return logNoisyModEvent(
    guild.id,
    () => {
      const { before, after } = highlightMessageEdit(previous.content, current.content);
      return {
        type: 'message_edited',
        guildId: guild.id,
        channelId,
        messageId: current.id,
        authorId: current.author.id,
        before,
        after,
      };
    },
    { route: destination.route },
  );
}
