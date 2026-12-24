import { SlashCommandBuilder } from 'discord.js';
import { beforeAll, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { testEnv } from './support/env.js';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

/**
 * The payload `/settings` registers with Discord, whole. Restructuring the builder must leave the
 * snapshot untouched; a deliberate option change updates it (`pnpm test -u`) in the same commit.
 */
it('registers the same /settings command', () => {
  const builder = new SlashCommandBuilder();
  client.stores
    .get('commands')
    .get('settings')
    ?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (value: SlashCommandBuilder) => void) => build(builder),
      registerContextMenuCommand: () => undefined,
    } as never);
  const data = builder.toJSON();
  expect(data.name).toBe('settings');
  expect(data.options?.length).toBeGreaterThan(10);
  expect(data).toMatchSnapshot();
});
