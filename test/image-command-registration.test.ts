import { ContextMenuCommandBuilder, SlashCommandBuilder } from 'discord.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { testEnv } from './support/env.js';

/**
 * What every image command registers with Discord, as JSON: names, descriptions, option order,
 * required flags, choices, install types and contexts. The image commands share option helpers, so
 * a change to one of those shows here for every command it reaches. Update the snapshot
 * (`pnpm test test/image-command-registration.test.ts -u`) only for a change that is meant.
 */
let client: ReturnType<typeof createClient>;
beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

describe('image command registration', () => {
  it('registers the same slash commands and context menus', () => {
    const registered: Record<string, unknown[]> = {};
    const commands = [...client.stores.get('commands').values()]
      .filter((command) => command.fullCategory[0] === 'image')
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(commands.length).toBeGreaterThanOrEqual(20);
    for (const command of commands) {
      const builders: unknown[] = [];
      command.registerApplicationCommands?.({
        registerChatInputCommand: (build: (b: SlashCommandBuilder) => unknown) => {
          const builder = new SlashCommandBuilder();
          build(builder);
          builders.push(builder.toJSON());
        },
        registerContextMenuCommand: (build: (b: ContextMenuCommandBuilder) => unknown) => {
          const builder = new ContextMenuCommandBuilder();
          build(builder);
          builders.push(builder.toJSON());
        },
      } as never);
      expect(builders.length, command.name).toBeGreaterThan(0);
      registered[command.name] = builders;
    }
    expect(registered).toMatchSnapshot();
  });
});
