import { ApplicationCommandOptionType, SlashCommandBuilder } from 'discord.js';
import { beforeAll, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { handlers } from '../src/commands/admin/settings.js';
import { testEnv } from './support/env.js';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

/** What `/settings` registers with Discord. */
function registered() {
  const builder = new SlashCommandBuilder();
  client.stores
    .get('commands')
    .get('settings')
    ?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (value: SlashCommandBuilder) => void) => build(builder),
      registerContextMenuCommand: () => undefined,
    } as never);
  return builder.toJSON();
}

/**
 * The payload, whole. Restructuring the builder must leave the snapshot untouched; a deliberate
 * option change updates it (`pnpm test -u`) in the same commit.
 */
it('registers the same /settings command', () => {
  const data = registered();
  expect(data.name).toBe('settings');
  expect(data.options?.length).toBeGreaterThan(10);
  expect(data).toMatchSnapshot();
});

/** Subcommands `chatInputRun` dispatches itself, before it looks in `handlers`. */
const dispatchedElsewhere = ['show', 'import dyno'];

it('has a handler for every registered subcommand, and registers every handler', () => {
  const subcommands = (registered().options ?? []).flatMap((option) =>
    option.type === ApplicationCommandOptionType.SubcommandGroup
      ? (option.options ?? []).map((sub) => `${option.name} ${sub.name}`)
      : [option.name],
  );
  const handled = Object.entries(handlers).flatMap(([group, subs]) =>
    Object.keys(subs).map((sub) => `${group} ${sub}`),
  );
  expect(
    subcommands.filter((name) => !handled.includes(name) && !dispatchedElsewhere.includes(name)),
    'These /settings subcommands are registered but answer "Unknown subcommand.": add each to `handlers` in src/commands/admin/settings.ts.',
  ).toEqual([]);
  expect(
    [...handled, ...dispatchedElsewhere].filter((name) => !subcommands.includes(name)),
    'These /settings handlers can never run: register the subcommand in src/commands/admin/settings.ts or remove the handler.',
  ).toEqual([]);
  expect(handled.filter((name) => dispatchedElsewhere.includes(name))).toEqual([]);
});
