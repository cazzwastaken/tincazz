import { Events, MessageFlags } from 'discord.js';
import { beforeAll, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';

// Sapphire keeps global state, so a second client in the same process loses its built-in
// preconditions. Share one client across the tests in this file.
let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

it('?ping replies with latency', async () => {
  const edit = vi.fn();
  const message = {
    content: '?ping',
    createdTimestamp: 1000,
    author: { bot: false, id: '1' },
    webhookId: null,
    system: false,
    guild: { id: '2', members: { me: { id: '9' }, fetchMe: async () => ({ id: '9' }) } },
    guildId: '2',
    channel: {
      id: '3',
      type: 0,
      isDMBased: () => false,
      isThread: () => false,
      permissionsFor: () => ({ has: () => true }),
    },
    client,
    reply: vi.fn(async (_payload: unknown) => ({ createdTimestamp: 1042, edit })),
  };
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(edit).toHaveBeenCalledTimes(1), { timeout: 2000 });
  const ping = message.reply.mock.calls[0]?.[0] as { flags?: number } | undefined;
  expect(ping?.flags).toBe(MessageFlags.IsComponentsV2);
  expect(cardText(ping)).toBe('Pinging...');
  const pong = edit.mock.calls[0]?.[0] as { flags?: number } | undefined;
  expect(pong?.flags).toBe(MessageFlags.IsComponentsV2);
  expect(cardText(pong)).toMatch(/^Pong! Round trip: 42ms/);
});

it('/ping replies with latency', async () => {
  const interaction = {
    isChatInputCommand: () => true,
    isContextMenuCommand: () => false,
    isAutocomplete: () => false,
    isMessageComponent: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    commandName: 'ping',
    commandId: '1',
    createdTimestamp: 1000,
    client,
    guildId: '2',
    channelId: '3',
    user: { id: '1' },
    reply: vi.fn(async (_payload: unknown) => ({
      resource: { message: { createdTimestamp: 1042 } },
    })),
    editReply: vi.fn(async (_payload: unknown) => ({})),
  };

  client.emit(Events.InteractionCreate, interaction as never);

  await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalledTimes(1), {
    timeout: 2000,
  });
  const ping = interaction.reply.mock.calls[0]?.[0] as
    | { flags?: number; withResponse?: boolean }
    | undefined;
  expect(ping?.flags).toBe(MessageFlags.IsComponentsV2);
  expect(ping?.withResponse).toBe(true);
  expect(cardText(ping)).toBe('Pinging...');
  const pong = interaction.editReply.mock.calls[0]?.[0] as { flags?: number } | undefined;
  expect(pong?.flags).toBe(MessageFlags.IsComponentsV2);
  expect(cardText(pong)).toMatch(/^Pong! Round trip: 42ms/);
});
