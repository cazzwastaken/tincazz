import { container } from '@sapphire/framework';
import { ComponentType } from 'discord.js';
import type { LoggedAttachment } from './message-attachments.js';

export const messageSnapshotLimits = {
  ttlMs: 24 * 60 * 60_000,
  maxMessages: 10_000,
};

export interface MessageSnapshot {
  guildId: string;
  channelId: string;
  messageId: string;
  authorId?: string;
  bot: boolean;
  system: boolean;
  webhook: boolean;
  type?: number;
  content: string;
  attachments: readonly LoggedAttachment[];
  at: number;
}

interface RawAuthor {
  id?: string;
  bot?: boolean;
  system?: boolean;
}

interface RawMessage {
  id: string;
  guild_id?: string;
  channel_id: string;
  author?: RawAuthor;
  content?: string;
  components?: unknown;
  attachments?: readonly {
    id: string;
    filename: string;
    size: number;
    url: string;
    proxy_url: string;
  }[];
  type?: number;
  webhook_id?: string;
}

declare module '@sapphire/pieces' {
  interface Container {
    moderationMessageSnapshots?: Map<string, MessageSnapshot>;
  }
}

function snapshots(): Map<string, MessageSnapshot> {
  container.moderationMessageSnapshots ??= new Map();
  return container.moderationMessageSnapshots;
}

/** Raw events also cover messages Discord.js did not cache before a restart. */
export function rememberMessageSnapshot(message: RawMessage): MessageSnapshot | undefined {
  if (!message.guild_id) return;
  const previous = messageSnapshot(message.guild_id, message.channel_id, message.id);
  if (!message.author && !previous) return;
  const content =
    message.content === undefined && message.components === undefined
      ? (previous?.content ?? '')
      : [
          typeof message.content === 'string' ? message.content : '',
          rawCardText(message.components),
        ]
          .filter((part) => part.trim() !== '')
          .join('\n');
  const snapshot: MessageSnapshot = {
    guildId: message.guild_id,
    channelId: message.channel_id,
    messageId: message.id,
    authorId: message.author?.id ?? previous?.authorId,
    bot: message.author ? message.author.bot === true : (previous?.bot ?? false),
    system: message.author ? message.author.system === true : (previous?.system ?? false),
    webhook: Boolean(message.webhook_id ?? previous?.webhook),
    type: message.type ?? previous?.type,
    content,
    attachments:
      message.attachments?.map(({ id, filename, size, url, proxy_url }) => ({
        id,
        name: filename,
        size,
        url,
        proxyUrl: proxy_url,
      })) ??
      previous?.attachments ??
      [],
    at: Date.now(),
  };
  const store = snapshots();
  store.delete(message.id);
  store.set(message.id, snapshot);
  for (const [id, old] of store) {
    if (
      store.size <= messageSnapshotLimits.maxMessages &&
      old.at >= Date.now() - messageSnapshotLimits.ttlMs
    )
      break;
    store.delete(id);
  }
  return snapshot;
}

export function messageSnapshot(guildId: string, channelId: string, messageId: string) {
  const store = snapshots();
  const snapshot = store.get(messageId);
  if (!snapshot) return undefined;
  if (snapshot.at < Date.now() - messageSnapshotLimits.ttlMs) {
    store.delete(messageId);
    return undefined;
  }
  return snapshot.guildId === guildId && snapshot.channelId === channelId ? snapshot : undefined;
}

export function forgetMessageSnapshot(messageId: string): void {
  snapshots().delete(messageId);
}

/** Text from raw Components V2 card payloads, retained without a Discord.js message instance. */
export function rawCardText(components: unknown): string {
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
