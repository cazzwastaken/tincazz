import { container, Events, Identifiers, UserError } from '@sapphire/framework';
import { MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { setAiChatEnabled } from '../src/features/ai-chat/index.js';
import { errorReply } from '../src/features/ui/index.js';
import {
  claimCooldownNotice,
  cooldownNoticeLimits,
  denialText,
  resetCooldownNotices,
} from '../src/listeners/command-denied.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';

// Sapphire keeps global state: share one client across the tests in this file.
let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

// A precondition of the bot's own: its message is shown as written.
const denied = (context?: unknown) =>
  new UserError({ identifier: 'gameChannel', message: 'Wait 5s', context });

/** What Sapphire's Cooldown precondition returns. */
const onCooldown = (remaining?: number) =>
  new UserError({
    identifier: Identifiers.PreconditionCooldown,
    message: "There is a cooldown in effect for this message command. It'll be available <t:9:R>.",
    context: remaining === undefined ? {} : { remaining },
  });

beforeEach(() => resetCooldownNotices());
afterEach(() => vi.useRealTimers());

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

it("words Sapphire's built-in denials in the bot's own terms", () => {
  const now = 1_000_000;
  expect(denialText(onCooldown(6400), now)).toBe('On cooldown: try again <t:1007:R>.');
  expect(denialText(onCooldown(), now)).toBe('On cooldown: try again in a moment.');
  const sapphire = (identifier: string) =>
    denialText(new UserError({ identifier, message: 'this chat input command' }), now);
  expect(sapphire(Identifiers.PreconditionRunIn)).toBe(
    'That command does not work in this kind of channel.',
  );
  expect(sapphire(Identifiers.CommandDisabled)).toBe('That command is turned off.');
  for (const identifier of [
    Identifiers.PreconditionCooldown,
    Identifiers.PreconditionRunIn,
    Identifiers.PreconditionNSFW,
    Identifiers.CommandDisabled,
    Identifiers.PreconditionUnavailable,
    Identifiers.PreconditionMissingMessageHandler,
    Identifiers.PreconditionMissingChatInputHandler,
    Identifiers.PreconditionMissingContextMenuHandler,
    Identifiers.PreconditionClientPermissionsNoClient,
    Identifiers.PreconditionClientPermissionsNoPermissions,
    Identifiers.PreconditionUserPermissionsNoPermissions,
  ]) {
    expect(sapphire(identifier), identifier).not.toContain('chat input');
  }
  // A missing-permission denial lists the permissions, and a custom one is the bot's own text.
  expect(sapphire(Identifiers.PreconditionClientPermissions)).toBe('this chat input command');
  expect(denialText(denied(), now)).toBe('Wait 5s');
});

it('tells a slash command on cooldown when to try again', async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  const interaction = interactionStub();
  emitSlash(onCooldown(7000), interaction);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1));
  expect(interaction.reply).toHaveBeenCalledWith(errorReply('On cooldown: try again <t:1007:R>.'));
});

it('answers a prefix command on cooldown once per user and window', async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  const reply = vi.fn(async (_options?: unknown) => undefined);
  const spam = (authorId: string, name: string, remaining: number) =>
    client.emit(Events.MessageCommandDenied, onCooldown(remaining), {
      message: { id: '7', author: { id: authorId }, reply },
      command: { name, category: 'image' },
    } as never);
  const replies = async (count: number) => {
    await vi.advanceTimersByTimeAsync(0);
    expect(reply).toHaveBeenCalledTimes(count);
  };

  spam('1', 'petpet', 5000);
  await replies(1);
  expect(cardText(reply.mock.calls[0]?.[0])).toBe('On cooldown: try again <t:1005:R>.');
  spam('1', 'petpet', 4000);
  spam('1', 'petpet', 3000);
  await replies(1);
  // Another user, and another command of the same user, have their own notice.
  spam('2', 'petpet', 5000);
  spam('1', 'caption', 5000);
  await replies(3);
  // The window is over: the next denial is a new cooldown.
  await vi.advanceTimersByTimeAsync(5000);
  spam('1', 'petpet', 5000);
  await replies(4);
});

it('keeps the cooldown notices bounded', () => {
  const { maxEntries, fallbackMs } = cooldownNoticeLimits;
  for (let user = 0; user < maxEntries; user++) {
    expect(claimCooldownNotice(`${user}:pet`, 60_000, 0)).toBe(true);
  }
  // Full of live entries: the oldest gives way, the rest still hold.
  expect(claimCooldownNotice('new:pet', undefined, 1)).toBe(true);
  expect(claimCooldownNotice('1:pet', 60_000, 2)).toBe(false);
  expect(claimCooldownNotice('0:pet', 60_000, 2)).toBe(true);
  expect(claimCooldownNotice('new:pet', undefined, fallbackMs)).toBe(false);
  expect(claimCooldownNotice('new:pet', undefined, fallbackMs + 1)).toBe(true);
});
