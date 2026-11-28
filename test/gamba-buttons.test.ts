import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { container } from '@sapphire/framework';
import { Events, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { spins } from '../src/db/schema.js';
import { debit, findWallet, getOrCreateWallet } from '../src/features/economy/index.js';
import { notYourSpin } from '../src/features/gamba/index.js';
import { testEnv } from './support/env.js';
import { makeButton } from './support/interaction.js';

// See gamba-command.test.ts: patch the real crypto.randomInt for natively loaded pieces.
function mockRandomInt(...values: number[]) {
  const spy = vi.spyOn(crypto, 'randomInt').mockReturnValue(values.at(-1) as never);
  for (const value of values.slice(0, -1).reverse()) {
    spy.mockReturnValueOnce(value as never);
  }
  syncBuiltinESMExports();
}

const json = (value: unknown) => JSON.stringify(value);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('gamba buttons', () => {
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  beforeEach(() => {
    container.db = openDatabase(':memory:');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });

  const spinCount = () => container.db.select().from(spins).all().length;

  async function click(customId: string, userId = '1', messageId = 'm1') {
    const interaction = makeButton(client, { customId, userId, messageId });
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1));
    return interaction;
  }

  const finalCard = (interaction: Awaited<ReturnType<typeof click>>) =>
    json(interaction.reply.mock.calls[0]);

  it('ignores an old free-spin button', async () => {
    const interaction = makeButton(client, { customId: 'gamba:again:1:0', userId: '1' });
    client.emit(Events.InteractionCreate, interaction as never);
    await wait(50);

    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.update).not.toHaveBeenCalled();
    expect(spinCount()).toBe(0);
  });

  it('plays the same bet again and announces a triple with a ping', async () => {
    mockRandomInt(0);
    const interaction = await click('gamba:again:1:100');

    expect(finalCard(interaction)).toContain('Bet 100 → 1,000');
    await vi.waitFor(() => expect(interaction.announce).toHaveBeenCalledTimes(1), {
      timeout: 2000,
    });
    expect(interaction.announce.mock.calls[0]?.[0]).toMatchObject({
      allowedMentions: { users: ['1'] },
    });
  });

  it('plays a doubled bet', async () => {
    mockRandomInt(0, 3, 6);
    const interaction = await click('gamba:double:1:200');

    expect(finalCard(interaction)).toContain('Bet 200 → 0 (-200)');
  });

  it('tells another user it is not their spin', async () => {
    mockRandomInt(0, 3, 6);
    const interaction = await click('gamba:again:1:100', '5');

    expect(json(interaction.reply.mock.calls[0])).toContain(notYourSpin);
    expect((interaction.reply.mock.calls[0] as unknown as [{ flags: number }])[0].flags).toBe(
      MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    );
    expect(interaction.update).not.toHaveBeenCalled();
    expect(findWallet(container.db, '2', '5')).toBeUndefined();
    expect(spinCount()).toBe(0);
  });

  it('rejects a stale button when the balance dropped below the bet', async () => {
    getOrCreateWallet(container.db, '2', '1', 1000);
    debit(container.db, { guildId: '2', userId: '1', amount: 950, reason: 'bet', now: 1000 });
    const interaction = await click('gamba:again:1:100');

    expect(json(interaction.reply.mock.calls[0])).toContain(
      'You have 50 coins. Try a smaller bet.',
    );
    expect(interaction.update).not.toHaveBeenCalled();
    expect(spinCount()).toBe(0);
  });

  it('keeps both older and newer cards playable', async () => {
    mockRandomInt(0, 3, 6, 0, 3, 6);
    for (const card of ['m2', 'm1']) {
      const interaction = await click('gamba:again:1:10', '1', card);
      expect(finalCard(interaction)).toContain('gamba:again:1:10');
    }
    expect(spinCount()).toBe(2);
  });

  it('ignores tampered and foreign custom ids', async () => {
    const tampered = makeButton(client, { customId: 'gamba:again:1:999999', userId: '1' });
    const foreign = makeButton(client, { customId: 'other:thing', userId: '1' });
    client.emit(Events.InteractionCreate, tampered as never);
    client.emit(Events.InteractionCreate, foreign as never);
    await wait(100);

    for (const interaction of [tampered, foreign]) {
      expect(interaction.reply).not.toHaveBeenCalled();
      expect(interaction.update).not.toHaveBeenCalled();
    }
    expect(spinCount()).toBe(0);
  });

  it('announces a triple even if Discord omits the result message', async () => {
    mockRandomInt(0);
    const interaction = makeButton(client, { customId: 'gamba:again:1:100', userId: '1' });
    interaction.reply.mockResolvedValueOnce({ resource: { message: null } } as never);
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalledTimes(1));
    expect(interaction.followUp.mock.calls[0]?.[0]).toMatchObject({
      allowedMentions: { users: ['1'] },
    });
    expect(spinCount()).toBe(1);
  });

  it('logs an announcement failure and does not rethrow', async () => {
    mockRandomInt(0);
    const error = vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
    const interaction = makeButton(client, { customId: 'gamba:again:1:100', userId: '1' });
    interaction.announce.mockRejectedValue(new Error('boom') as never);
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(error).toHaveBeenCalled(), { timeout: 2000 });

    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.update).not.toHaveBeenCalled();
  });

  it('settles every rapid press on one card against the available balance', async () => {
    mockRandomInt(0, 3, 6, 0, 3, 6);
    const [first, second, last] = await Promise.all([
      click('gamba:again:1:333'),
      click('gamba:double:1:666'),
      click('gamba:again:1:333'),
    ]);

    expect(finalCard(first)).toContain('Bet 333 → 0 (-333)');
    expect(finalCard(second)).toContain('Bet 666 → 0 (-666)');
    expect(finalCard(last)).toContain('You have 1 coin');
    for (const interaction of [first, second]) {
      expect(interaction.reply.mock.calls[0]?.[0]).toMatchObject({
        flags: MessageFlags.IsComponentsV2,
      });
      expect(interaction.update).not.toHaveBeenCalled();
      expect(interaction.editReply).not.toHaveBeenCalled();
    }
    expect(spinCount()).toBe(2);
    expect(findWallet(container.db, '2', '1')?.balance).toBe(1);
  });

  it('settles a second press while the reply to the first is still pending', async () => {
    mockRandomInt(0, 3, 6, 0, 3, 6);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = makeButton(client, { customId: 'gamba:again:1:10', userId: '1' });
    first.reply.mockImplementationOnce(async () => {
      await pending;
      return { resource: { message: { reply: first.announce } } };
    });
    client.emit(Events.InteractionCreate, first as never);
    try {
      await vi.waitFor(() => expect(first.reply).toHaveBeenCalledTimes(1));
      const second = await click('gamba:again:1:10');

      expect(finalCard(first)).toContain('balance 990');
      expect(finalCard(second)).toContain('balance 980');
      expect(second.reply.mock.calls[0]?.[0]).toMatchObject({
        flags: MessageFlags.IsComponentsV2,
      });
      expect(spinCount()).toBe(2);
      expect(findWallet(container.db, '2', '1')?.balance).toBe(980);
    } finally {
      release();
    }
  });

  it('retries a failed result reply without settling the wager twice', async () => {
    mockRandomInt(0, 3, 6);
    vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
    const interaction = makeButton(client, { customId: 'gamba:again:1:100', userId: '1' });
    interaction.reply.mockRejectedValueOnce(new Error('reply failed'));
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(2));

    expect(json(interaction.reply.mock.calls[1])).toContain('Bet 100 → 0 (-100)');
    expect(spinCount()).toBe(1);
  });

  it('posts the settled card and winner announcement when the interaction has expired', async () => {
    mockRandomInt(0);
    vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
    const interaction = makeButton(client, { customId: 'gamba:again:1:100', userId: '1' });
    interaction.reply.mockRejectedValue(new Error('Unknown interaction'));
    const announce = vi.fn();
    interaction.message.reply.mockResolvedValue({ reply: announce });
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1));

    expect(interaction.reply).toHaveBeenCalledTimes(2);
    expect(interaction.message.reply).toHaveBeenCalledTimes(1);
    expect(interaction.message.reply.mock.calls[0]?.[0]).toMatchObject({
      failIfNotExists: false,
      allowedMentions: { parse: [], repliedUser: false },
    });
    expect(json(interaction.message.reply.mock.calls[0])).toContain('Bet 100 → 1,000');
    expect(announce.mock.calls[0]?.[0]).toMatchObject({ allowedMentions: { users: ['1'] } });
    expect(spinCount()).toBe(1);
  });
});
