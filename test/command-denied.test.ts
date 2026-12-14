import { container, Events, UserError } from '@sapphire/framework';
import { MessageFlags } from 'discord.js';
import { beforeAll, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { setAiChatEnabled } from '../src/features/ai-chat/index.js';
import { errorReply } from '../src/features/ui/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';

// Sapphire keeps global state: share one client across the tests in this file.
let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

const denied = (context?: unknown) =>
  new UserError({ identifier: 'preconditionCooldown', message: 'Wait 5s', context });

function interactionStub(state: { replied?: boolean; deferred?: boolean } = {}) {
  return {
    id: '42',
    replied: state.replied ?? false,
    deferred: state.deferred ?? false,
    reply: vi.fn(async () => undefined),
    followUp: vi.fn(async () => undefined),
  };
}

const emitSlash = (error: UserError, interaction: ReturnType<typeof interactionStub>) =>
  client.emit(Events.ChatInputCommandDenied, error, { interaction } as never);

it('replies ephemerally to a denied slash command', async () => {
  const interaction = interactionStub();
  emitSlash(denied(), interaction);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1));
  expect(interaction.reply).toHaveBeenCalledWith(errorReply('Wait 5s'));
  expect(interaction.followUp).not.toHaveBeenCalled();
});

it('follows up when the denied interaction was deferred', async () => {
  const interaction = interactionStub({ deferred: true });
  emitSlash(denied(), interaction);
  await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalledTimes(1));
  expect(interaction.followUp).toHaveBeenCalledWith(errorReply('Wait 5s'));
  expect(interaction.reply).not.toHaveBeenCalled();
});

it('replies to a denied prefix command with a public card', async () => {
  const message = {
    id: '7',
    reply: vi.fn(async (_options?: unknown) => undefined),
  };
  client.emit(Events.MessageCommandDenied, denied(), { message } as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalledTimes(1));
  const reply = message.reply.mock.calls[0]?.[0] as unknown as { flags: number };
  expect(reply.flags).toBe(MessageFlags.IsComponentsV2);
  expect(cardText(reply)).toContain('Wait 5s');
});

it('sends nothing for a silent denial', async () => {
  const interaction = interactionStub();
  const message = { id: '7', reply: vi.fn(async () => undefined) };
  emitSlash(denied({ silent: true }), interaction);
  client.emit(Events.MessageCommandDenied, denied({ silent: true }), { message } as never);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(interaction.reply).not.toHaveBeenCalled();
  expect(message.reply).not.toHaveBeenCalled();
});

it('logs a failing reply instead of throwing', async () => {
  const warn = vi.spyOn(container.logger, 'warn').mockImplementation(() => undefined);
  const interaction = interactionStub();
  interaction.reply.mockRejectedValue(new Error('Unknown interaction'));
  const message = { id: '7', reply: vi.fn().mockRejectedValue(new Error('Missing access')) };
  emitSlash(denied(), interaction);
  client.emit(Events.MessageCommandDenied, denied(), { message } as never);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
});

it('replies ephemerally to a denied context menu command', async () => {
  const interaction = interactionStub();
  client.emit(Events.ContextMenuCommandDenied, denied(), { interaction } as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1));
  expect(interaction.reply).toHaveBeenCalledWith(errorReply('Wait 5s'));
});

it('stays quiet for an image command a mention left to AI chat, and replies where AI chat is off', async () => {
  const botId = '123456789012345678';
  const previous = { aiChat: container.aiChat, db: container.db };
  container.db = openDatabase(':memory:');
  try {
    const petpet = client.stores.get('commands').get('petpet');
    const help = client.stores.get('commands').get('help');
    const messageStub = (id: string) => ({
      id,
      guildId: '2',
      channelId: '3',
      channel: { id: '3' },
      member: null,
      reply: vi.fn(async (_options?: unknown) => undefined),
    });
    const emitMention = (message: ReturnType<typeof messageStub>, command: unknown) =>
      client.emit(Events.MessageCommandDenied, denied(), {
        message,
        command,
        context: { prefix: `<@${botId}>`, commandName: 'pet', commandPrefix: `<@${botId}>` },
      } as never);

    container.aiChat = {} as never;
    setAiChatEnabled(container.db, '2', true, 1);
    const quiet = messageStub('8');
    emitMention(quiet, petpet);
    const other = messageStub('9');
    emitMention(other, help);
    await vi.waitFor(() => expect(other.reply).toHaveBeenCalledTimes(1));
    expect(quiet.reply).not.toHaveBeenCalled();

    container.aiChat = undefined;
    const off = messageStub('10');
    emitMention(off, petpet);
    await vi.waitFor(() => expect(off.reply).toHaveBeenCalledTimes(1));
  } finally {
    container.aiChat = previous.aiChat;
    container.db = previous.db;
  }
});
