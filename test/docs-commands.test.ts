import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SapphireClient } from '@sapphire/framework';
import { ApplicationCommandOptionType, SlashCommandBuilder } from 'discord.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { testEnv } from './support/env.js';

/** Not guides: one lists what was removed or rejected, the other is a checklist for a rollout. */
const notGuides = new Set(['decisions.md', 'moderation-live-test.md']);
/** Commands whose subcommands are one list in the guide (`/act <action>`), not a line each. */
const families = new Set(['act']);

const root = join(import.meta.dirname, '..');
const guides = [
  'README.md',
  ...readdirSync(join(root, 'docs'))
    .filter((file) => file.endsWith('.md') && !notGuides.has(file))
    .map((file) => join('docs', file)),
]
  // A command can wrap over two lines.
  .map((file) => readFileSync(join(root, file), 'utf8').replace(/\s+/g, ' '))
  .join('\n');

/** Whether the command is written in full, so `/role add` is not found in `/role add-all`. */
const documented = (path: string) => new RegExp(`${path}(?![\\w-])`).test(guides);

let client: SapphireClient;
const paths: string[] = [];

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  for (const command of client.stores.get('commands').values()) {
    command.registerApplicationCommands?.({
      registerChatInputCommand: (build: (builder: SlashCommandBuilder) => unknown) => {
        const builder = new SlashCommandBuilder();
        build(builder);
        const { name, options = [] } = builder.toJSON();
        paths.push(`/${name}`);
        if (families.has(name)) return;
        for (const option of options) {
          if (option.type === ApplicationCommandOptionType.Subcommand) {
            paths.push(`/${name} ${option.name}`);
          } else if (option.type === ApplicationCommandOptionType.SubcommandGroup) {
            for (const sub of option.options ?? []) {
              paths.push(`/${name} ${option.name} ${sub.name}`);
            }
          }
        }
      },
      registerContextMenuCommand: () => undefined,
    } as never);
  }
});

describe('command guides', () => {
  it('writes every command and subcommand in full in the README or a guide', () => {
    expect(paths).toContain('/settings autorole add');
    expect(
      paths.filter((path) => !documented(path)),
      'Players and staff cannot find these commands. Write each one in full, as listed here, in the guide of its feature in docs/ (or the README): "/tickets category role-remove", not "role-add and role-remove".',
    ).toEqual([]);
  });
});
