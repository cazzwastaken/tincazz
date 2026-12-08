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
import { addGameChannel } from '../src/features/settings/index.js';
import { cardText } from './support/card.js';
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

  const emit = (interaction: ReturnType<typeof makeButton>) =>
    client.emit(Events.InteractionCreate, interaction as never);

  const button = (customId: string, userId = '1', messageId = 'm1') =>
    makeButton(client, { customId, userId, messageId });

  /** Presses a button and waits for its answer: a card update or a private rejection. */
  async function click(customId: string, userId = '1', messageId = 'm1') {
    const interaction = button(customId, userId, messageId);
    emit(interaction);
    await vi.waitFor(() =>
      expect(interaction.update.mock.calls.length + interaction.reply.mock.calls.length).toBe(1),
    );
    return interaction;
  }

  const finalCard = (interaction: ReturnType<typeof makeButton>) =>
    json(interaction.update.mock.calls[0]);

  /** The card was updated in place and nothing else was sent or edited. */
  function expectUpdatedInPlace(interaction: ReturnType<typeof makeButton>) {
    expect(interaction.update).toHaveBeenCalledTimes(1);
    expect(interaction.update.mock.calls[0]?.[0]).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
    });
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(interaction.editReply).not.toHaveBeenCalled();
    expect(interaction.message.edit).not.toHaveBeenCalled();
  }

  /** A private reply that leaves the card alone. */
  function expectRejected(interaction: ReturnType<typeof makeButton>, text: string) {
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(json(interaction.reply.mock.calls[0])).toContain(text);
    expect(interaction.reply.mock.calls[0]?.[0]).toMatchObject({
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
    expect(interaction.update).not.toHaveBeenCalled();
    expect(interaction.message.edit).not.toHaveBeenCalled();
    expect(interaction.announce).not.toHaveBeenCalled();
    expect(spinCount()).toBe(0);
  }

  const quietErrors = () => vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);

  it('ignores an old free-spin button', async () => {
    const interaction = button('gamba:again:1:0');
    emit(interaction);
    await wait(50);

    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.update).not.toHaveBeenCalled();
    expect(spinCount()).toBe(0);
  });

  it('plays the same bet again on the same card', async () => {
    mockRandomInt(0, 3, 6);
    const interaction = await click('gamba:again:1:100');

    expectUpdatedInPlace(interaction);
    expect(finalCard(interaction)).toContain('Bet 100 → 0 (-100)');
    expect(interaction.announce).not.toHaveBeenCalled();
  });

  it('plays a doubled bet on the same card', async () => {
    mockRandomInt(0, 3, 6);
    const interaction = await click('gamba:double:1:200');

    expectUpdatedInPlace(interaction);
    expect(finalCard(interaction)).toContain('Bet 200 → 0 (-200)');
  });

  it('announces a triple as a reply to the card, pinging only the player', async () => {
    mockRandomInt(0);
    const interaction = await click('gamba:again:1:100');
    await vi.waitFor(() => expect(interaction.announce).toHaveBeenCalledTimes(1));

    expectUpdatedInPlace(interaction);
    expect(finalCard(interaction)).toContain('Bet 100 → 1,000');
    expect(interaction.announce.mock.calls[0]?.[0]).toMatchObject({
      allowedMentions: { users: ['1'] },
    });
    expect(interaction.update.mock.invocationCallOrder[0]).toBeLessThan(
      interaction.announce.mock.invocationCallOrder[0] as number,
    );
  });

  it('tells another user it is not their spin', async () => {
    const interaction = await click('gamba:again:1:100', '5');

    expectRejected(interaction, notYourSpin);
    expect(findWallet(container.db, '2', '5')).toBeUndefined();
  });

  it('privately rejects a press outside the game channels', async () => {
    addGameChannel(container.db, '2', '99', 1);
    const interaction = await click('gamba:again:1:100');

    expectRejected(interaction, 'Games can only be played in <#99>.');
    expect(findWallet(container.db, '2', '1')).toBeUndefined();
  });

  it('rejects a stale button when the balance dropped below the bet', async () => {
    getOrCreateWallet(container.db, '2', '1', 1000);
    debit(container.db, { guildId: '2', userId: '1', amount: 950, reason: 'bet', now: 1000 });
    const interaction = await click('gamba:again:1:100');

    expectRejected(interaction, 'You have 50 coins. Try a smaller bet.');
  });

  it('keeps both older and newer cards playable', async () => {
    mockRandomInt(0, 3, 6, 0, 3, 6);
    for (const card of ['m2', 'm1']) {
      const interaction = await click('gamba:again:1:10', '1', card);
      expectUpdatedInPlace(interaction);
      expect(finalCard(interaction)).toContain('gamba:again:1:10');
    }
    expect(spinCount()).toBe(2);
  });

  it('ignores tampered and foreign custom ids', async () => {
    const tampered = button('gamba:again:1:999999');
    const foreign = button('other:thing');
    emit(tampered);
    emit(foreign);
    await wait(100);

    for (const interaction of [tampered, foreign]) {
      expect(interaction.reply).not.toHaveBeenCalled();
      expect(interaction.update).not.toHaveBeenCalled();
    }
    expect(spinCount()).toBe(0);
  });

  it('logs an announcement failure and does not rethrow', async () => {
    mockRandomInt(0);
    const error = quietErrors();
    const interaction = button('gamba:again:1:100');
    interaction.announce.mockRejectedValue(new Error('boom') as never);
    emit(interaction);
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    await wait(50);

    expectUpdatedInPlace(interaction);
    expect(error.mock.calls[0]?.[0]).toContain('announcement');
  });

  it('settles every rapid press on one card against the available balance', async () => {
    mockRandomInt(0, 3, 6, 0, 3, 6);
    const [first, second, last] = await Promise.all([
      click('gamba:again:1:333'),
      click('gamba:double:1:666'),
      click('gamba:again:1:333'),
    ]);

    for (const interaction of [first, second]) {
      expectUpdatedInPlace(interaction);
    }
    expect(finalCard(first)).toContain('Bet 333 → 0 (-333)');
    expect(finalCard(second)).toContain('Bet 666 → 0 (-666)');
    expect(json(last.reply.mock.calls[0])).toContain('You have 1 coin');
    expect(last.update).not.toHaveBeenCalled();
    expect(spinCount()).toBe(2);
    expect(findWallet(container.db, '2', '1')?.balance).toBe(1);
  });

  it('settles a second press while the update of the first is still pending', async () => {
    mockRandomInt(0, 3, 6, 0, 3, 6);
    let release: () => void = () => undefined;
    const pending = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    });
    const first = button('gamba:again:1:10');
    first.update.mockImplementationOnce(() => pending);
    emit(first);
    try {
      await vi.waitFor(() => expect(first.update).toHaveBeenCalledTimes(1));
      const second = await click('gamba:again:1:10');

      expectUpdatedInPlace(second);
      expect(finalCard(first)).toContain('balance 990');
      expect(finalCard(second)).toContain('balance 980');
      expect(spinCount()).toBe(2);
      expect(findWallet(container.db, '2', '1')?.balance).toBe(980);
    } finally {
      release();
    }
  });

  it('edits the card with bot credentials when the update fails', async () => {
    mockRandomInt(0, 3, 6);
    const error = quietErrors();
    const interaction = button('gamba:again:1:100');
    interaction.update.mockRejectedValue(new Error('Unknown interaction'));
    emit(interaction);
    await vi.waitFor(() => expect(interaction.message.edit).toHaveBeenCalledTimes(1));
    await wait(50);

    expect(json(interaction.message.edit.mock.calls[0])).toContain('Bet 100 → 0 (-100)');
    expect(interaction.update).toHaveBeenCalledTimes(1);
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(interaction.message.reply).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(spinCount()).toBe(1);
    expect(findWallet(container.db, '2', '1')?.balance).toBe(900);
  });

  it('announces a triple on the card after falling back to an edit', async () => {
    mockRandomInt(0);
    quietErrors();
    const interaction = button('gamba:again:1:100');
    interaction.update.mockRejectedValue(new Error('Unknown interaction'));
    emit(interaction);
    await vi.waitFor(() => expect(interaction.announce).toHaveBeenCalledTimes(1));

    expect(interaction.message.edit).toHaveBeenCalledTimes(1);
    expect(interaction.announce.mock.calls[0]?.[0]).toMatchObject({
      allowedMentions: { users: ['1'] },
    });
    expect(spinCount()).toBe(1);
  });

  it('posts the result to the channel when the card cannot be updated or edited', async () => {
    mockRandomInt(0);
    const error = quietErrors();
    const interaction = button('gamba:again:1:100');
    interaction.update.mockRejectedValue(new Error('Unknown interaction'));
    interaction.message.edit.mockRejectedValue(new Error('Unknown Message'));
    const announce = vi.fn(async (_options: unknown) => ({}));
    interaction.message.reply.mockResolvedValueOnce({ reply: announce });
    emit(interaction);
    await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1));

    expect(interaction.message.reply).toHaveBeenCalledTimes(1);
    expect(interaction.message.reply.mock.calls[0]?.[0]).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      failIfNotExists: false,
      allowedMentions: { parse: [], repliedUser: false },
    });
    expect(json(interaction.message.reply.mock.calls[0])).toContain('Bet 100 → 1,000');
    expect(announce.mock.calls[0]?.[0]).toMatchObject({ allowedMentions: { users: ['1'] } });
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(2);
    expect(spinCount()).toBe(1);
  });

  it('logs when no delivery works and never settles twice', async () => {
    mockRandomInt(0, 3, 6);
    const error = quietErrors();
    const interaction = button('gamba:again:1:100');
    interaction.update.mockRejectedValue(new Error('Unknown interaction'));
    interaction.message.edit.mockRejectedValue(new Error('Unknown Message'));
    interaction.message.reply.mockRejectedValue(new Error('Missing Permissions'));
    emit(interaction);
    // The only reply left is the private generic error, never a second result card.
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1));

    const reply = interaction.reply.mock.calls[0]?.[0];
    expect(cardText(reply)).toContain('Something went wrong');
    expect(reply).toMatchObject({
      flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    });
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(error.mock.calls.map(([message]) => String(message))).toEqual(
      expect.arrayContaining([expect.stringContaining('Missing Permissions')]),
    );
    expect(spinCount()).toBe(1);
    expect(findWallet(container.db, '2', '1')?.balance).toBe(900);
  });
});
