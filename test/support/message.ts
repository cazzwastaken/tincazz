import { ChannelType, Collection } from 'discord.js';
import { vi } from 'vitest';
import type { createClient } from '../../src/client.js';
import { makeUser } from './interaction.js';

let made = 0;

/** `base` with `overrides` on top, typed so an overridden field has the override's type. */
function merge<B extends object, O extends object>(base: B, overrides?: O) {
  return { ...base, ...overrides } as unknown as Omit<B, keyof O> & O;
}

/** A server for a message, with the bot in it; `members` adds to its member manager. */
export function messageGuild<M extends object = object>(id = '2', members?: M) {
  const me = { id: '9' };
  return { id, members: { me, fetchMe: async () => me, ...(members as M) } };
}

/** A text channel the bot may do everything in, with `overrides` on top. */
export function messageChannel<O extends object = object>(overrides?: O) {
  const base = {
    id: '3',
    type: ChannelType.GuildText,
    isDMBased: () => false,
    isThread: () => false,
    isSendable: () => true,
    sendTyping: vi.fn(async () => undefined),
    // Sapphire checks View Channel and Send Messages before it runs any prefix command.
    permissionsFor: () => ({ has: (_permission: bigint) => true }),
  };
  return merge(base, overrides);
}

/**
 * A message as the gateway hands it to the listeners, for a prefix command:
 * `client.emit(Events.MessageCreate, makeMessage(client, '?ping') as never)`. Sent by user `1` in
 * channel `3` of server `2`, with no attachment, reply or mention; `overrides` replaces whole
 * fields, so build a changed guild or channel with `messageGuild` and `messageChannel`.
 */
export function makeMessage<O extends object = object>(
  client: ReturnType<typeof createClient>,
  content: string,
  overrides?: O,
) {
  made += 1;
  const base = {
    id: `message-${made}`,
    content,
    createdTimestamp: 1000,
    author: makeUser('1'),
    member: null,
    webhookId: null,
    system: false,
    attachments: new Collection<string, unknown>(),
    stickers: new Collection<string, unknown>(),
    embeds: [],
    mentions: {
      users: new Collection<string, unknown>(),
      members: new Collection<string, unknown>(),
      roles: new Collection<string, unknown>(),
      channels: new Collection<string, unknown>(),
    },
    reference: null,
    guild: messageGuild(),
    guildId: '2',
    inGuild: () => true,
    channelId: '3',
    channel: messageChannel(),
    client,
    reply: vi.fn(async (_payload: unknown) => ({ createdTimestamp: 1042, edit: vi.fn() })),
  };
  return merge(base, overrides);
}
