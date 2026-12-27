import { container } from '@sapphire/framework';
import { Events, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { findWallet } from '../src/features/economy/index.js';
import { setHoneypot } from '../src/features/honeypot/index.js';
import { setStoredPrefix } from '../src/features/settings/prefix.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeMessage } from './support/message.js';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
});

it('rewards a plain message', async () => {
  client.emit(Events.MessageCreate, makeMessage(client, 'hello') as never);
  await vi.waitFor(() => expect(findWallet(container.db, '2', '1')?.balance).toBe(1_005), {
    timeout: 2000,
  });
});

it('ignores commands and bots', async () => {
  client.emit(Events.MessageCreate, makeMessage(client, '?ping') as never);
  client.emit(
    Events.MessageCreate,
    makeMessage(client, 'hello', { author: { bot: true, id: '1' } }) as never,
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(findWallet(container.db, '2', '1')).toBeUndefined();
});

it('pays nothing in the honeypot channel', async () => {
  setHoneypot(container.db, '2', '3', 'card-1', 1);
  // staff member so the honeypot listener ignores it; only the reward skip is under test
  client.emit(
    Events.MessageCreate,
    makeMessage(client, 'hello', {
      member: {
        joinedTimestamp: 0,
        permissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
        roles: { highest: { position: 1 } },
      },
    }) as never,
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(findWallet(container.db, '2', '1')).toBeUndefined();
});

it("skips the server's own prefix and rewards the default there", async () => {
  setStoredPrefix(container.db, '2', '!', 1);
  client.emit(Events.MessageCreate, makeMessage(client, '!ping') as never);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(findWallet(container.db, '2', '1')).toBeUndefined();
  client.emit(Events.MessageCreate, makeMessage(client, '?not a command here') as never);
  await vi.waitFor(() => expect(findWallet(container.db, '2', '1')?.balance).toBe(1_005), {
    timeout: 2000,
  });
});
