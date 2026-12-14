import { beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { testEnv } from './support/env.js';

let client: ReturnType<typeof createClient>;
beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

describe('prefix command names and aliases', () => {
  it('never collide: Sapphire would silently give a shared word to one command', () => {
    const owners = new Map<string, string>();
    const clashes: string[] = [];
    for (const command of client.stores.get('commands').values()) {
      for (const word of [command.name, ...command.aliases]) {
        const key = word.toLowerCase();
        const owner = owners.get(key);
        if (owner !== undefined && owner !== command.name) {
          clashes.push(`${key}: ${owner} and ${command.name}`);
        }
        owners.set(key, command.name);
      }
    }
    expect(clashes).toEqual([]);
    for (const word of ['triggered', 'wanted', 'jail', 'rip', 'watermark', 'ifunny', 'frame']) {
      expect(owners.has(word), word).toBe(true);
    }
  });
});
