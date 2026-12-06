import { container } from '@sapphire/framework';
import { type ClientEvents, type Guild, MessageType } from 'discord.js';
import { messageLogsMode } from '../settings/store.js';
import { bindSignalRoute } from './message-audience.js';
import { logNoisyModEvent } from './message-budget.js';
import { isOwnBanPurge, isOwnDelete } from './own-deletes.js';

type DeletedMessage = ClientEvents['messageDelete'][0];
const snippetLimit = 240;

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
  const safe = text
    .replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\b(?:(?:https?|ftp|discord):\/\/|www\.)\S+/giu, '[link removed]')
    .replaceAll('\\', '∖')
    .replaceAll('`', 'ˋ')
    .replaceAll('@', '＠')
    .replaceAll('<', '‹')
    .replaceAll('>', '›')
    .trim();
  if (!safe) return '(no text)';
  const clipped =
    safe.length > snippetLimit
      ? `${safe.slice(0, snippetLimit).replace(/\p{Surrogate}$/u, '')}…`
      : safe;
  return `\`${clipped}\``;
}

export function onModMessageDelete(message: DeletedMessage) {
  const { guild, channelId, author } = message;
  if (!guild || !loggable(message, container.client.user?.id)) return;
  if (isOwnDelete(channelId, message.id)) return;
  if (author && isOwnBanPurge(guild.id, author.id)) return;
  const destination = messageRoute(guild, channelId);
  if (!destination) return;
  const { mode, route } = destination;
  const text =
    mode === 'content' && !message.partial && message.content
      ? snippet(message.content)
      : undefined;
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
    () => ({
      type: 'message_edited',
      guildId: guild.id,
      channelId,
      messageId: current.id,
      authorId: current.author.id,
      before: snippet(previous.content),
      after: snippet(current.content),
    }),
    { route: destination.route },
  );
}
