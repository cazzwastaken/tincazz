import { SlashCommandBuilder } from 'discord.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { testEnv } from './support/env.js';

/**
 * Discord rejects a slash command whose names, descriptions, option names and descriptions and
 * choice names and string values add up to more than this. Each builder checks its own fields, so
 * only this sum catches it, and it would otherwise fail when the commands register after a deploy.
 */
const registrationLimit = 8000;

type Json = {
  name?: string;
  description?: string;
  value?: unknown;
  options?: Json[];
  choices?: Json[];
};

function size(node: Json): number {
  let total = (node.name?.length ?? 0) + (node.description?.length ?? 0);
  if (typeof node.value === 'string') total += node.value.length;
  for (const child of [...(node.options ?? []), ...(node.choices ?? [])]) total += size(child);
  return total;
}

let client: ReturnType<typeof createClient>;
beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

describe('slash command registration size', () => {
  it('keeps every chat input command under the limit Discord enforces', () => {
    const sizes: Record<string, number> = {};
    for (const command of client.stores.get('commands').values()) {
      command.registerApplicationCommands?.({
        registerChatInputCommand: (build: (b: SlashCommandBuilder) => unknown) => {
          const builder = new SlashCommandBuilder();
          build(builder);
          sizes[builder.name] = size(builder.toJSON() as Json);
        },
        registerContextMenuCommand: () => undefined,
      } as never);
    }
    expect(Object.keys(sizes)).toContain('settings');
    for (const [name, total] of Object.entries(sizes)) {
      expect(total, `/${name} is ${total} of ${registrationLimit}`).toBeLessThanOrEqual(
        registrationLimit,
      );
    }
    // Leave room to grow: say so before a command is close to the edge.
    expect(sizes.settings, `/settings is ${sizes.settings}`).toBeLessThan(registrationLimit * 0.9);
  });
});
