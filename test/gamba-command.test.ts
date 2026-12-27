import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { container, Events as SapphireEvents } from '@sapphire/framework';
import { Events, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { spins } from '../src/db/schema.js';
import { findWallet } from '../src/features/economy/index.js';
import { addGameChannel } from '../src/features/settings/game-channels.js';
import { setJackpotRole, setLogChannel } from '../src/features/settings/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { deferred } from './support/deferred.js';
import { testEnv } from './support/env.js';
import { makeChatInput } from './support/interaction.js';
import { makeMessage } from './support/message.js';

// Sapphire loads the command with Node's native loader, so vi.mock cannot reach it. Patch the real
// crypto.randomInt instead and re-sync the builtin ESM exports so native imports see it.
function mockRandomInt(...values: number[]) {
  const spy = vi.spyOn(crypto, 'randomInt').mockReturnValue(values.at(-1) as never);
  for (const value of values.slice(0, -1).reverse()) {
    spy.mockReturnValueOnce(value as never);
  }
  syncBuiltinESMExports();
}

const json = (value: unknown) => JSON.stringify(value);

function buildClient() {
  return createClient(testEnv);
}

function gambaMessage(
  client: ReturnType<typeof buildClient>,
  content: string,
  overrides: Record<string, unknown> = {},
) {
  const reply = vi.fn(async (_options: Record<string, unknown>) => ({}));
  const message = makeMessage(client, content, {
    member: { roles: { add: vi.fn(async () => undefined) } },
    reply: vi.fn(async (_options: Record<string, unknown>) => ({ reply })),
    spinReply: reply,
  });
  return Object.assign(message, overrides);
}

describe('gamba', () => {
  // Sapphire keeps global state, so a second client in the same process loses its built-in
  // preconditions. Share one client across the tests in this file.
  let client: ReturnType<typeof buildClient>;

  beforeAll(async () => {
    client = buildClient();
    await client.stores.load();
  });

  beforeEach(() => {
    container.db = testDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });

  async function run(content: string, overrides: Record<string, unknown> = {}) {
    const message = gambaMessage(client, content, overrides);
    client.emit(Events.MessageCreate, message as never);
    await vi.waitFor(() => expect(message.reply).toHaveBeenCalledTimes(1), { timeout: 2000 });
    return message;
  }

  // Gamba is made for spamming: it must never be rate limited.
  it('has no cooldown on the command or by client default', () => {
    const command = client.stores.get('commands').get('gamba');
    // Entries nest: an array container holds more entries.
    const names = (entry: object): string[] =>
      'entries' in entry
        ? (entry.entries as object[]).flatMap(names)
        : [(entry as { name: string }).name];

    expect(command).toBeDefined();
    expect(names(command?.preconditions as object)).not.toContain('Cooldown');
    expect(command?.options.cooldownDelay).toBeUndefined();
    expect(command?.options.cooldownLimit).toBeUndefined();
    expect(client.options.defaultCooldown).toBeUndefined();
  });

  describe('?gamba', () => {
    it('treats a bare ?gamba as a 1-coin bet with no follow-up on a loss', async () => {
      mockRandomInt(0, 3, 6);
      const message = await run('?gamba');
      await new Promise((resolve) => setTimeout(resolve, 100));

      const [options] = message.reply.mock.calls[0] as unknown as [
        { content: string; flags?: number },
      ];
      expect(options.flags).toBeUndefined();
      expect(options.content).toBe('😭 🤕 😠\nbet 1 → 0 · balance 999');
      expect(options).toMatchObject({ allowedMentions: { repliedUser: true } });
      expect(message.spinReply).not.toHaveBeenCalled();
    });

    it('sends a follow-up after the roll on a triple and pings only the winner', async () => {
      mockRandomInt(0);
      const message = await run('?gamba 10');
      await vi.waitFor(() => expect(message.spinReply).toHaveBeenCalledTimes(1), {
        timeout: 2000,
      });

      expect(message.spinReply.mock.calls[0]?.[0]).toMatchObject({
        content: expect.stringContaining('<@1> won! +100 coins'),
        allowedMentions: { users: ['1'] },
      });
      expect(message.reply.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(message.spinReply).mock.invocationCallOrder[0] as number,
      );
    });

    it('settles a lost wager', async () => {
      mockRandomInt(0, 3, 6);
      const message = await run('?gamba 100');

      expect(json(message.reply.mock.calls[0])).toContain('bet 100 → 0 · balance 900');
      expect(findWallet(container.db, '2', '1')?.balance).toBe(900);
    });

    it('bets at most 10,000 on all', async () => {
      mockRandomInt(0, 3, 6, 0, 3, 6);
      await run('?gamba');
      container.db.$client.prepare('update wallets set balance = 50000').run();
      const message = await run('?gamba all');

      expect(json(message.reply.mock.calls[0])).toContain('bet 10,000 → 0');
    });

    it('replies with an error card for a bad bet', async () => {
      const message = await run('?gamba lol');

      const [options] = message.reply.mock.calls[0] as unknown as [Record<string, unknown>];
      expect(cardText(options)).toContain("isn't a bet");
      expect(options).toMatchObject({
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
      expect(options).not.toHaveProperty('content');
      expect(container.db.select().from(spins).all()).toEqual([]);
    });

    it('refuses a prefix spin outside the game channels with an error card and no wager', async () => {
      addGameChannel(container.db, '2', 'c1', 1);
      const message = await run('?gamba 10');

      const [options] = message.reply.mock.calls[0] as unknown as [Record<string, unknown>];
      expect(cardText(options)).toContain('Games can only be played in <#c1>.');
      expect(options).toMatchObject({
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
      expect(options).not.toHaveProperty('content');
      expect(container.db.select().from(spins).all()).toEqual([]);
    });

    it('explains an unaffordable bet', async () => {
      const message = await run('?gamba 5000');

      expect(json(message.reply.mock.calls[0])).toContain(
        'You have 1,000 coins. Try a smaller bet.',
      );
    });

    it('points to /bailout when the balance is under the bailout threshold', async () => {
      mockRandomInt(0, 3, 6);
      await run('?gamba');
      container.db.$client.prepare('update wallets set balance = 5').run();
      const message = await run('?gamba 10');

      expect(json(message.reply.mock.calls[0])).toContain(
        'You have 5 coins. `/bailout` is available.',
      );
    });

    it('does not run in DMs, and the denial is answered', async () => {
      mockRandomInt(0);
      const message = gambaMessage(client, '?gamba', {
        guild: null,
        guildId: null,
        channel: { id: '3', type: 1, isDMBased: () => true, isThread: () => false },
      });

      client.emit(Events.MessageCreate, message as never);
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(message.reply).toHaveBeenCalledTimes(1);
      expect(cardText(message.reply.mock.calls[0]?.[0])).toMatch(/\S/);
      expect(message.member?.roles.add).not.toHaveBeenCalled();
    });

    it('jackpot assigns the role', async () => {
      setJackpotRole(container.db, '2', '77', 1);
      mockRandomInt(20);
      const message = await run('?gamba');
      await vi.waitFor(() => expect(message.spinReply).toHaveBeenCalledTimes(1), {
        timeout: 2000,
      });

      expect(message.member?.roles.add).toHaveBeenCalledWith('77', 'gamba jackpot');
      expect(json(message.spinReply.mock.calls[0])).toContain('You are a pro!');
    });

    it('jackpot without a configured role skips the assignment and the role line', async () => {
      mockRandomInt(20);
      const message = await run('?gamba');
      await vi.waitFor(() => expect(message.spinReply).toHaveBeenCalledTimes(1), {
        timeout: 2000,
      });

      expect(message.member?.roles.add).not.toHaveBeenCalled();
      expect(json(message.spinReply.mock.calls[0])).not.toContain('You are a pro');
      expect(json(message.spinReply.mock.calls[0])).toContain('won!');
    });

    it('jackpot announces a failed role assignment', async () => {
      setJackpotRole(container.db, '2', '77', 1);
      mockRandomInt(20);
      const message = await run('?gamba', {
        member: {
          roles: { add: vi.fn(async () => Promise.reject(new Error('Missing Permissions'))) },
        },
      });
      await vi.waitFor(() => expect(message.spinReply).toHaveBeenCalledTimes(1), {
        timeout: 2000,
      });

      expect(json(message.spinReply.mock.calls[0])).toContain("couldn't assign the role");
      expect(findWallet(container.db, '2', '1')?.balance).toBeGreaterThan(1_000);
    });

    it('logs a jackpot before replying, so a failed reply still leaves the log', async () => {
      const send = vi.fn(async () => ({}));
      client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
      setLogChannel(container.db, '2', 'economy', '50', 1);
      mockRandomInt(20);
      // Not `run`: the failed reply is followed by the error listener's own attempt to reply.
      const message = gambaMessage(client, '?gamba', {
        reply: vi.fn(async () => Promise.reject(new Error('Unknown Channel'))),
      });
      vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
      vi.spyOn(container.logger, 'warn').mockImplementation(() => undefined);
      client.emit(Events.MessageCreate, message as never);
      try {
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1), { timeout: 2000 });
        expect(send.mock.invocationCallOrder[0]).toBeLessThan(
          message.reply.mock.invocationCallOrder[0] as number,
        );
      } finally {
        client.channels.cache.delete('50');
      }
    });

    it('jackpot with no cached member', async () => {
      setJackpotRole(container.db, '2', '77', 1);
      mockRandomInt(20);
      const message = await run('?gamba', { member: null });
      await vi.waitFor(() => expect(message.spinReply).toHaveBeenCalledTimes(1), {
        timeout: 2000,
      });

      expect(json(message.spinReply.mock.calls[0])).toContain("couldn't assign the role");
    });

    it('settles another ?gamba while the first reply is pending', async () => {
      mockRandomInt(0, 3, 6, 0, 3, 6);
      let release: () => void = () => undefined;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = gambaMessage(client, '?gamba 10');
      first.reply.mockImplementationOnce(async () => {
        await pending;
        return { reply: first.spinReply };
      });
      client.emit(Events.MessageCreate, first as never);
      try {
        await vi.waitFor(() => expect(first.reply).toHaveBeenCalledTimes(1));
        const second = await run('?gamba 10');
        expect(json(first.reply.mock.calls[0])).toContain('balance 990');
        expect(json(second.reply.mock.calls[0])).toContain('balance 980');
        expect(findWallet(container.db, '2', '1')?.balance).toBe(980);
      } finally {
        release();
      }
    });

    it('settles and answers every ?gamba in a back-to-back burst', async () => {
      const count = 8;
      mockRandomInt(...Array.from({ length: count }, () => [0, 3, 6]).flat());
      const denied = vi.fn();
      client.on(SapphireEvents.MessageCommandDenied, denied);
      try {
        const messages = Array.from({ length: count }, () => gambaMessage(client, '?gamba 10'));
        for (const message of messages) {
          client.emit(Events.MessageCreate, message as never);
        }
        await vi.waitFor(
          () => {
            for (const message of messages) {
              expect(message.reply).toHaveBeenCalledTimes(1);
            }
          },
          { timeout: 2000 },
        );

        for (const message of messages) {
          expect(json(message.reply.mock.calls[0])).toContain('bet 10 → 0');
        }
        expect(denied).not.toHaveBeenCalled();
        expect(container.db.select().from(spins).all()).toHaveLength(count);
        expect(findWallet(container.db, '2', '1')?.balance).toBe(1_000 - 10 * count);
      } finally {
        client.off(SapphireEvents.MessageCommandDenied, denied);
      }
    });

    it('posts the result and the follow-up when the command message is already deleted', async () => {
      mockRandomInt(0);
      vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
      const spinReply = vi.fn(async (_options: Record<string, unknown>) => ({}));
      // Discord rejects a reply to a deleted message unless failIfNotExists is false.
      const reply = vi.fn(async (options: Record<string, unknown>) => {
        if (options.failIfNotExists !== false) throw new Error('Unknown message');
        return { reply: spinReply };
      });
      const message = await run('?gamba 10', { reply });
      await vi.waitFor(() => expect(spinReply).toHaveBeenCalledTimes(1), { timeout: 2000 });

      expect(message.reply.mock.calls[0]?.[0]).toMatchObject({
        content: expect.stringContaining('bet 10'),
        failIfNotExists: false,
        allowedMentions: { repliedUser: true },
      });
      expect(findWallet(container.db, '2', '1')?.balance).toBe(1_090);
    });

    it('keeps the roll when the follow-up fails', async () => {
      mockRandomInt(0);
      const error = vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
      const spinReply = vi.fn(async () => Promise.reject(new Error('Unknown Message')));
      const message = gambaMessage(client, '?gamba 10');
      message.reply = vi.fn(async () => ({ reply: spinReply })) as never;

      client.emit(Events.MessageCreate, message as never);
      await vi.waitFor(() => expect(spinReply).toHaveBeenCalledTimes(1), { timeout: 2000 });
      await vi.waitFor(() => expect(error).toHaveBeenCalled(), { timeout: 2000 });

      expect(message.reply).toHaveBeenCalledTimes(1);
      expect(findWallet(container.db, '2', '1')?.balance).toBe(1_090);
    });
  });

  describe('/gamba', () => {
    async function runSlash(options: Record<string, unknown> = {}, member?: object) {
      // The runIn precondition fetches the channel over REST, which needs a token.
      vi.spyOn(client.channels, 'fetch').mockResolvedValue({
        type: 0,
        isDMBased: () => false,
        isThread: () => false,
      } as never);
      const interaction = makeChatInput(client, { commandName: 'gamba', userId: '1', options });
      if (member) Object.assign(interaction, { member, inCachedGuild: () => true });
      client.emit(Events.InteractionCreate, interaction as never);
      await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1), {
        timeout: 2000,
      });
      return interaction;
    }

    it('replies once with the final result card and never edits it', async () => {
      mockRandomInt(0, 3, 6);
      const interaction = await runSlash({ bet: 'all' });
      await new Promise((resolve) => setTimeout(resolve, 50));

      const [options] = interaction.reply.mock.calls[0] as unknown as [{ withResponse: boolean }];
      expect(options.withResponse).toBe(true);
      expect(json(options)).toContain('Bet 1,000 → 0 (-1,000)');
      expect(json(options)).toContain('gamba:again:1:1000');
      expect(json(options)).not.toContain('spinning');
      expect(interaction.reply).toHaveBeenCalledTimes(1);
      expect(interaction.editReply).not.toHaveBeenCalled();
      expect(findWallet(container.db, '2', '1')?.balance).toBe(0);
    });

    it('announces a triple with a follow-up when Discord omits the result message', async () => {
      mockRandomInt(0);
      vi.spyOn(client.channels, 'fetch').mockResolvedValue({
        type: 0,
        isDMBased: () => false,
        isThread: () => false,
      } as never);
      const interaction = makeChatInput(client, { commandName: 'gamba', userId: '1' });
      interaction.reply.mockResolvedValueOnce({ resource: { message: null } } as never);
      const followUp = vi.fn(async (_options: unknown) => undefined);
      Object.assign(interaction, { followUp });
      client.emit(Events.InteractionCreate, interaction as never);
      await vi.waitFor(() => expect(followUp).toHaveBeenCalledTimes(1), { timeout: 2000 });

      expect(followUp.mock.calls[0]?.[0]).toMatchObject({ allowedMentions: { users: ['1'] } });
      expect(container.db.select().from(spins).all()).toHaveLength(1);
    });

    it('retries a failed reply without settling the wager twice', async () => {
      mockRandomInt(0, 3, 6);
      vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
      vi.spyOn(client.channels, 'fetch').mockResolvedValue({
        type: 0,
        isDMBased: () => false,
        isThread: () => false,
      } as never);
      const interaction = makeChatInput(client, {
        commandName: 'gamba',
        userId: '1',
        options: { bet: '10' },
      });
      interaction.reply.mockRejectedValueOnce(new Error('reply failed'));
      client.emit(Events.InteractionCreate, interaction as never);
      await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(2), {
        timeout: 2000,
      });

      expect(json(interaction.reply.mock.calls[1])).toContain('Bet 10 → 0 (-10)');
      expect(container.db.select().from(spins).all()).toHaveLength(1);
    });

    it('replies ephemerally to a bad bet', async () => {
      const interaction = await runSlash({ bet: 'lol' });

      const [options] = interaction.reply.mock.calls[0] as unknown as [{ flags: number }];
      expect(json(options)).toContain("isn't a bet");
      expect(options.flags & MessageFlags.Ephemeral).toBeTruthy();
    });

    it('settles overlapping /gamba spins even if the first response is delayed', async () => {
      mockRandomInt(0, 3, 6, 0, 3, 6);
      vi.spyOn(client.channels, 'fetch').mockResolvedValue({
        type: 0,
        isDMBased: () => false,
        isThread: () => false,
      } as never);
      const make = () =>
        makeChatInput(client, { commandName: 'gamba', userId: '1', options: { bet: '10' } });
      const first = make();
      const second = make();
      const olderCard = '1100000000000000000';
      const newerCard = '1100000000000000001';
      let release: () => void = () => undefined;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      first.reply.mockImplementationOnce(async () => {
        await pending;
        return { resource: { message: { id: olderCard, reply: first.announce } } };
      });
      second.reply.mockResolvedValueOnce({
        resource: { message: { id: newerCard, reply: second.announce } },
      });
      client.emit(Events.InteractionCreate, first as never);
      try {
        await vi.waitFor(() => expect(first.reply).toHaveBeenCalledTimes(1));
        client.emit(Events.InteractionCreate, second as never);
        await vi.waitFor(() => expect(second.reply).toHaveBeenCalledTimes(1), {
          timeout: 2000,
        });
        expect(json(second.reply.mock.calls[0])).toContain('balance 980');
      } finally {
        release();
      }

      expect(findWallet(container.db, '2', '1')?.balance).toBe(980);
      expect(json(first.reply.mock.calls[0])).toContain('balance 990');
    });

    it('shows a jackpot at once while the role request hangs, then announces and logs it', async () => {
      setJackpotRole(container.db, '2', '77', 1);
      setLogChannel(container.db, '2', 'economy', '50', 1);
      const send = vi.fn(async () => ({}));
      client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
      mockRandomInt(20);
      const role = deferred();
      const add = vi.fn(() => role.promise);
      try {
        const interaction = await runSlash({}, { roles: { add } });
        expect(add).toHaveBeenCalledWith('77', 'gamba jackpot');
        expect(json(interaction.reply.mock.calls[0])).toContain('Bet 1 →');
        expect(interaction.announce).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();

        role.resolve();
        await vi.waitFor(() => expect(interaction.announce).toHaveBeenCalledTimes(1));
        expect(json(interaction.announce.mock.calls[0])).toContain('You just won <@&77>');
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
        expect(json(send.mock.calls[0])).toContain('Jackpot role assigned');
      } finally {
        client.channels.cache.delete('50');
      }
    });

    it('announces a default-bet triple with a winner-only ping', async () => {
      mockRandomInt(0);
      const interaction = await runSlash();
      await vi.waitFor(() => expect(interaction.announce).toHaveBeenCalledTimes(1), {
        timeout: 2000,
      });

      expect(interaction.announce.mock.calls[0]).toMatchObject([
        { allowedMentions: { users: ['1'] } },
      ]);
    });
  });
});
