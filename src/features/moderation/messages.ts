import { container } from '@sapphire/framework';
import { type ClientEvents, type Guild, MessageType } from 'discord.js';
import { messageLogsMode } from '../settings/store.js';
import { canLogChannelSignal } from './message-audience.js';
import { logNoisyModEvent } from './message-budget.js';
import { isOwnBanPurge, isOwnDelete } from './own-deletes.js';

type DeletedMessage = ClientEvents['messageDelete'][0];
const snippetLimit = 240;

function modeFor(guild: Guild, channelId: string) {
  const { db } = container;
  const mode = messageLogsMode(db, guild.id);
  return mode !== 'off' && canLogChannelSignal(db, guild, channelId) ? mode : 'off';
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

function messageLines({ channelId, id, author }: DeletedMessage): string[] {
  return [
    `Channel ID: \`${channelId}\``,
    `Message ID: \`${id}\``,
    author ? `Author ID: \`${author.id}\`` : 'Author unavailable (not cached).',
  ];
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
  const { guild, channelId } = message;
  if (!guild || !loggable(message, container.client.user?.id)) return;
  if (isOwnDelete(channelId, message.id)) return;
  if (message.author && isOwnBanPurge(guild.id, message.author.id)) return;
  const mode = modeFor(guild, channelId);
  if (mode === 'off') return;
  return logNoisyModEvent(guild.id, () => {
    const lines = messageLines(message);
    if (mode === 'content' && !message.partial && message.content) {
      lines.push(`Deleted text: ${snippet(message.content)}`);
    }
    return { type: 'moderation_notice', title: 'Message deleted', lines };
  });
}

export function onModMessageBulkDelete(...[messages, channel]: ClientEvents['messageDeleteBulk']) {
  const { guild, id } = channel;
  if (modeFor(guild, id) === 'off') return;
  const botId = container.client.user?.id;
  let count = 0;
  for (const message of messages.values()) {
    // An uncached message has no author, so a ban purge can only be subtracted when cached.
    if (message.author && isOwnBanPurge(guild.id, message.author.id)) continue;
    if (loggable(message, botId)) count++;
  }
  if (count === 0) return;
  return logNoisyModEvent(guild.id, () => ({
    type: 'moderation_notice',
    title: 'Messages bulk deleted',
    lines: [`Channel ID: \`${id}\``, `Messages recorded: ${count}`],
  }));
}

export function onModMessageUpdate(...[previous, current]: ClientEvents['messageUpdate']) {
  const { guild, channelId } = current;
  if (!guild || previous.partial || current.partial || previous.content === current.content) return;
  const botId = container.client.user?.id;
  if (!loggable(previous, botId) || !loggable(current, botId)) return;
  const mode = modeFor(guild, channelId);
  if (mode === 'off') return;
  return logNoisyModEvent(guild.id, () => {
    const lines = messageLines(current);
    if (mode === 'content') {
      lines.push(`Before: ${snippet(previous.content)}`, `After: ${snippet(current.content)}`);
    }
    return { type: 'moderation_notice', title: 'Message edited', lines };
  });
}
