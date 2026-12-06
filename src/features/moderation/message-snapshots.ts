import { container } from '@sapphire/framework';
import { ComponentType } from 'discord.js';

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
export function rememberMessageSnapshot(message: RawMessage): void {
  if (!message.guild_id || !message.author) return;
  const content = [
    typeof message.content === 'string' ? message.content : '',
    rawCardText(message.components),
  ]
    .filter((part) => part.trim() !== '')
    .join('\n')
    .trim();
  const snapshot: MessageSnapshot = {
    guildId: message.guild_id,
    channelId: message.channel_id,
    messageId: message.id,
    authorId: message.author.id,
    bot: message.author.bot === true,
    system: message.author.system === true,
    webhook: Boolean(message.webhook_id),
    type: message.type,
    content,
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
