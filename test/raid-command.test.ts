import { container } from '@sapphire/framework';
import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { moderationCommand } from './support/moderation.js';
import { makeRaidWorld, raider, raidInput } from './support/raid.js';

let client: ReturnType<typeof createClient>;
beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});
beforeEach(() => {
  container.db = testDatabase();
});
afterEach(() => closeDatabase(container.db));

it('registers as a server-only command hidden behind Manage Server', () => {
  let json: ReturnType<SlashCommandBuilder['toJSON']> | undefined;
  moderationCommand(client, 'raid').registerApplicationCommands({
    registerChatInputCommand: (build: (builder: SlashCommandBuilder) => unknown) => {
      const builder = new SlashCommandBuilder();
      build(builder);
      json = builder.toJSON();
    },
  } as never);
  expect(json?.default_member_permissions).toBe(PermissionFlagsBits.ManageGuild.toString());
  expect(json?.options?.map(({ name }) => name)).toEqual(['pause', 'resume', 'status', 'ban']);
});

it('runs each subcommand, and the Confirm button finds the mass ban', async () => {
  const world = makeRaidWorld();
  const run = async (subcommand: string, options = {}) => {
    const input = raidInput(world, options);
    input.options.getSubcommand = () => subcommand as never;
    await moderationCommand(client, 'raid').chatInputRun(input as never);
    return input.editReply.mock.calls[0]?.[0];
  };
  expect(cardText(await run('status'))).toContain('**Invites:** not paused');
  expect(cardText(await run('pause', { duration: '1h' }))).toContain('**Invites:** paused');
  expect(cardText(await run('resume'))).toContain('**Invites:** not paused');
  const prompt = await run('ban', { users: raider(1) });
  const [customId] = cardButtons(prompt);
  const handler = client.stores.get('interaction-handlers').get('confirm-buttons') as unknown as {
    parseServer(interaction: unknown): { unwrapOr(value: undefined): { kind: string } | undefined };
  };
  expect(handler.parseServer({ customId }).unwrapOr(undefined)?.kind).toBe('raid-ban');
});
