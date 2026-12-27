import { container } from '@sapphire/framework';
import { Events } from 'discord.js';
import { expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { testEnv } from './support/env.js';

it('writes one log line with the shard for each gateway connection event', async () => {
  const client = createClient(testEnv);
  await client.stores.load();
  const lines: string[] = [];
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(container.logger, level).mockImplementation((text) => {
      lines.push(`${level}: ${String(text)}`);
    });
  }

  client.emit(Events.ShardReady, 7, undefined);
  client.emit(Events.ShardError, new Error('socket'), 7);
  client.emit(Events.ShardReconnecting, 7);
  client.emit(Events.ShardResume, 7, 3);
  client.emit(Events.ShardDisconnect, { code: 4004, reason: '', wasClean: true }, 7);
  client.emit(Events.Invalidated);

  expect(lines).toEqual([
    'info: Gateway shard 7 is ready',
    'warn: Gateway shard 7 connection error',
    'warn: Gateway shard 7 lost its connection, reconnecting',
    'info: Gateway shard 7 resumed (3 events replayed)',
    'error: Gateway shard 7 closed with code 4004 and will not reconnect',
    'error: The gateway session was invalidated',
  ]);
});
