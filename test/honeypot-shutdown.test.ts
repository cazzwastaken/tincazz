import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { setHoneypot } from '../src/features/honeypot/index.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { HoneypotListener } from '../src/listeners/honeypot.js';
import { createShutdown, trackListeners } from '../src/shutdown.js';
import { cardText } from './support/card.js';
import { deferred } from './support/deferred.js';
import { testEnv } from './support/env.js';

it('a shutdown between the ban and the unban waits for the unban and its log', async () => {
  const client = createClient(testEnv);
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
  setHoneypot(container.db, '2', '70', 'card-1', 1);
  setLogChannel(container.db, '2', 'mod', '90', 1);
  const logging = deferred();
  const send = vi.fn((_message: unknown) => logging.promise);
  client.channels.cache.set('90', { isSendable: () => true, send } as never);

  const untrack = trackListeners();
  const listener = new HoneypotListener({
    name: 'Honeypot',
    path: '',
    root: '',
    store: client.stores.get('listeners'),
  });

  const member = (position: number, bits = 0n) => ({
    joinedTimestamp: 1,
    permissions: new PermissionsBitField(bits),
    roles: { highest: { position } },
  });
  const unban = deferred();
  const remove = vi.fn(() => unban.promise);
  const message = {
    id: '80',
    guildId: '2',
    channelId: '70',
    webhookId: null,
    system: false,
    author: { id: '5', bot: false, createdTimestamp: 1, send: vi.fn(async () => ({})) },
    member: member(1),
    guild: {
      id: '2',
      name: 'Cazz',
      ownerId: '0',
      members: { me: member(8, PermissionFlagsBits.BanMembers) },
      bans: {
        create: vi.fn(async () => ({})),
        remove,
        fetch: vi.fn(async () => {
          const code = RESTJSONErrorCodes.UnknownBan;
          throw new DiscordAPIError({ code, message: 'Unknown Ban' }, code, 404, 'GET', '', {});
        }),
      },
    },
    delete: vi.fn(async () => ({})),
  };
  // As the gateway runs it: Sapphire's own wrapper, which the shutdown tracks.
  void (listener as unknown as { _run(message: unknown): Promise<void> })._run(message);
  untrack();
  await vi.waitFor(() => expect(remove).toHaveBeenCalled());

  const close = vi.fn(async () => {});
  const stopping = createShutdown({
    logger: { info: () => {}, error: () => {} },
    stopIntake: async () => {},
    close,
    exit: () => {},
    drainMs: 5000,
    timeoutMs: 6000,
  })('SIGTERM', 0);
  await new Promise(setImmediate);
  expect(close).not.toHaveBeenCalled();

  unban.resolve();
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  await new Promise(setImmediate);
  expect(close).not.toHaveBeenCalled();
  expect(cardText(send.mock.calls[0]?.[0])).toContain('Honeypot kick');

  logging.resolve();
  await stopping;
  expect(close).toHaveBeenCalledOnce();
});
