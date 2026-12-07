import { container } from '@sapphire/framework';
import { ComponentType } from 'discord.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  messageSnapshot,
  messageSnapshotLimits,
  rememberMessageSnapshot,
} from '../src/features/moderation/message-snapshots.js';
import { guildId } from './support/hall-permissions.js';

const channelId = '20';
const messageId = '40';
const authorId = '30';

beforeEach(() => {
  container.moderationMessageSnapshots = undefined;
});

afterEach(() => {
  container.moderationMessageSnapshots = undefined;
});

it('retains a recent uncached message author and text until deletion', () => {
  rememberMessageSnapshot({
    id: messageId,
    guild_id: guildId,
    channel_id: channelId,
    author: { id: authorId },
    content: 'deleted text',
  });
  expect(messageSnapshot(guildId, channelId, messageId)).toMatchObject({
    authorId,
    content: 'deleted text',
  });
  expect(messageSnapshot(guildId, channelId, messageId)).toBeDefined();
});

it('does not mix snapshots between channels or guilds', () => {
  rememberMessageSnapshot({
    id: messageId,
    guild_id: guildId,
    channel_id: channelId,
    author: { id: authorId },
    content: 'private',
  });
  expect(messageSnapshot('other', channelId, messageId)).toBeUndefined();
});

it('keeps evidence on a partial update and clears files when Discord sends an empty list', () => {
  const identity = { id: messageId, guild_id: guildId, channel_id: channelId };
  const url = 'https://cdn.discordapp.com/attachments/20/50/picture.png';
  rememberMessageSnapshot({
    ...identity,
    author: { id: authorId },
    content: 'image text',
    attachments: [{ id: '50', filename: 'picture.png', size: 8, url, proxy_url: url }],
  });
  rememberMessageSnapshot(identity);
  expect(messageSnapshot(guildId, channelId, messageId)).toMatchObject({
    authorId,
    content: 'image text',
    attachments: [{ name: 'picture.png', url }],
  });
  rememberMessageSnapshot({ ...identity, attachments: [] });
  expect(messageSnapshot(guildId, channelId, messageId)?.attachments).toEqual([]);
});

it('expires snapshots on reads as well as writes', () => {
  vi.useFakeTimers();
  rememberMessageSnapshot({
    id: messageId,
    guild_id: guildId,
    channel_id: channelId,
    author: { id: authorId },
    content: 'old',
  });
  vi.advanceTimersByTime(messageSnapshotLimits.ttlMs + 1);
  expect(messageSnapshot(guildId, channelId, messageId)).toBeUndefined();
  vi.useRealTimers();
});

it('retains bot card text for tamper alerts without changing its classification', () => {
  rememberMessageSnapshot({
    id: messageId,
    guild_id: guildId,
    channel_id: channelId,
    author: { id: 'bot', bot: true },
    content: '',
    components: [{ type: ComponentType.TextDisplay, content: 'log card text' }],
  });
  expect(messageSnapshot(guildId, channelId, messageId)).toMatchObject({
    bot: true,
    content: 'log card text',
  });
});

it('bounds the snapshot store', () => {
  for (let index = 0; index <= messageSnapshotLimits.maxMessages; index++) {
    rememberMessageSnapshot({
      id: String(index),
      guild_id: guildId,
      channel_id: channelId,
      author: { id: authorId },
      content: 'text',
    });
  }
  expect(container.moderationMessageSnapshots?.size).toBe(messageSnapshotLimits.maxMessages);
  expect(messageSnapshot(guildId, channelId, '0')).toBeUndefined();
});
