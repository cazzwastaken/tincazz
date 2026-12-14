import { describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { testEnv } from './support/env.js';

describe('prefix command names', () => {
  it('never gives two commands the same name or alias', async () => {
    const client = createClient(testEnv);
    await client.stores.load();
    const owners = new Map<string, string>();
    const clashes: string[] = [];
    for (const command of client.stores.get('commands').values()) {
      for (const word of [command.name, ...command.aliases]) {
        const key = word.toLowerCase();
        const owner = owners.get(key);
        if (owner !== undefined && owner !== command.name) {
          clashes.push(`${word}: ${owner} and ${command.name}`);
        }
        owners.set(key, command.name);
      }
    }
    expect(clashes).toEqual([]);
    expect(owners.get('ship')).toBe('ship');
    for (const word of ['triggered', 'wanted', 'jail', 'rip', 'watermark', 'frame']) {
      expect(owners.get(word), word).toBe(word);
    }
    expect(owners.get('ifunny')).toBe('watermark');
  });
});
