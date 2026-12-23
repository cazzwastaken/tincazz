import { MessageFlags } from 'discord.js';
import * as fc from 'fast-check';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { decodeMessageUserId, encodeMessageUserId } from '../src/features/logs/custom-ids.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';

const client = createClient(testEnv);

beforeAll(() => client.stores.load());
afterAll(() => client.destroy());

it('privately returns the author ID from a message log button', async () => {
  const interaction = {
    customId: encodeMessageUserId('123456789012345678'),
    guildId: '10',
    guild: { id: '10' },
    reply: vi.fn(async (_payload: unknown) => ({})),
  };
  const handler = client.stores.get('interaction-handlers').get('message-log-user');
  const parsed = await handler?.parse(interaction as never);
  expect(parsed?.isSome()).toBe(true);
  await handler?.run(interaction as never, parsed?.unwrap());
  expect(interaction.reply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    }),
  );
  expect(cardText(interaction.reply.mock.calls[0]?.[0] as never)).toBe(
    'User ID: `123456789012345678`',
  );
});

it('ignores unrelated message buttons', async () => {
  const handler = client.stores.get('interaction-handlers').get('message-log-user');
  const parsed = await handler?.parse({
    customId: 'other:123456789012345678',
    guildId: '10',
    guild: { id: '10' },
  } as never);
  expect(parsed?.isNone()).toBe(true);
});

it('round-trips valid user IDs and safely rejects arbitrary custom IDs', async () => {
  await fc.assert(
    fc.property(fc.stringMatching(/^\d{1,20}$/), (userId) => {
      expect(decodeMessageUserId(encodeMessageUserId(userId))).toBe(userId);
    }),
  );
  await fc.assert(
    fc.property(fc.string({ unit: 'binary' }), (customId) => {
      const decoded = decodeMessageUserId(customId);
      if (decoded !== undefined) expect(decoded).toMatch(/^\d{1,20}$/);
    }),
  );
});
