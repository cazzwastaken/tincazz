import { gunzipSync } from 'node:zlib';
import { container, Events } from '@sapphire/framework';
import { type AttachmentBuilder, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { wallets } from '../src/db/schema.js';
import { exportMessages } from '../src/features/privacy/index.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { deferred } from './support/deferred.js';
import { testEnv } from './support/env.js';
import { makeChatInput } from './support/interaction.js';

let client: ReturnType<typeof createClient>;
const cooldownText = /cooldown/i;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(container.logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

function press(userId: string, extra: Record<string, unknown> = {}) {
  const base = makeChatInput(client, { commandName: 'privacy', subcommand: 'export', userId });
  return Object.assign(base, {
    deferReply: vi.fn(async (_options: unknown) => {
      base.deferred = true;
    }),
    editReply: vi.fn(async (_reply: unknown): Promise<unknown> => ({})),
    followUp: vi.fn(async (_reply: unknown) => undefined),
    ...extra,
  });
}

const send = (interaction: ReturnType<typeof press>) =>
  client.emit(Events.InteractionCreate, interaction as never);

/** Runs it and returns the last thing the user was shown. */
async function run(interaction: ReturnType<typeof press>) {
  const settled = deferred();
  const events = [Events.ChatInputCommandFinish, Events.ChatInputCommandDenied];
  const done = () => settled.resolve();
  for (const event of events) client.on(event, done);
  send(interaction);
  await settled.promise;
  for (const event of events) client.off(event, done);
  await vi.waitFor(() => expect(shown(interaction)).toBeDefined());
  return shown(interaction);
}

const shown = (interaction: ReturnType<typeof press>) =>
  (interaction.editReply.mock.calls.at(-1) ?? interaction.reply.mock.calls.at(-1))?.[0] as
    | { files?: AttachmentBuilder[] }
    | undefined;

function fileOf(reply: { files?: AttachmentBuilder[] } | undefined) {
  const file = reply?.files?.[0];
  if (!file) return undefined;
  const data = file.attachment as Buffer;
  return JSON.parse((file.name?.endsWith('.gz') ? gunzipSync(data) : data).toString());
}

describe('/privacy export', () => {
  it('sends the file privately, with the data of the one who ran it only', async () => {
    for (const [userId, balance] of [
      ['p1', 111],
      ['p2', 222],
    ] as const) {
      container.db.insert(wallets).values({ guildId: '7', userId, balance, createdAt: 0 }).run();
    }
    const interaction = press('p1');
    const file = fileOf(await run(interaction));
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(file.userId).toBe('p1');
    expect(file.servers).toEqual([
      { serverId: '7', wallet: expect.objectContaining({ balance: 111 }) },
    ]);
  });

  it('works in a DM and in a server without the bot', async () => {
    expect(fileOf(await run(press('d1', { guildId: null, guild: null })))).toBeDefined();
    expect(fileOf(await run(press('d2', { guildId: '99', guild: null })))).toBeDefined();
  });

  it('is limited once a file was sent', async () => {
    expect(fileOf(await run(press('c1')))).toBeDefined();
    expect(cardText(await run(press('c1')))).toMatch(cooldownText);
  });

  it('can be run again at once when the file could not be made', async () => {
    const { db } = container;
    container.db = { $client: db.$client } as never;
    const failed = await run(press('f1'));
    expect(cardText(failed)).toBe(exportMessages.failed);
    container.db = db;
    expect(fileOf(await run(press('f1')))).toBeDefined();
  });

  it('can be run again at once when Discord refused the file, and says where to try', async () => {
    const editReply = vi.fn(async (reply: { files?: unknown }) => {
      if (reply.files) throw new Error('Missing Permissions');
      return {};
    });
    expect(cardText(await run(press('r1', { editReply })))).toBe(exportMessages.notSent);
    expect(fileOf(await run(press('r1')))).toBeDefined();
  });

  it('can be run again at once when the interaction was already gone', async () => {
    const gone = press('g1', {
      deferReply: vi.fn(async () => {
        throw new Error('Unknown interaction');
      }),
    });
    send(gone);
    await vi.waitFor(() => expect(gone.reply).toHaveBeenCalled());
    expect(fileOf(await run(press('g1')))).toBeDefined();
  });

  it('makes two files at once, and refuses the third without costing its cooldown', async () => {
    const held = deferred<void>();
    const waiting = ['b1', 'b2'].map((id) => press(id, { deferReply: () => held.promise }));
    for (const interaction of waiting) send(interaction);
    const third = press('b3');
    expect(cardText(await run(third))).toBe(exportMessages.busy);
    expect(third.deferReply).not.toHaveBeenCalled();

    held.resolve();
    await vi.waitFor(() => {
      for (const interaction of waiting) expect(fileOf(shown(interaction))).toBeDefined();
    });
    expect(fileOf(await run(press('b3')))).toBeDefined();
  });

  it('makes one file at a time for a user, even past their cooldown', async () => {
    const held = deferred<void>();
    const first = press('o1', { deferReply: () => held.promise });
    const now = Date.now();
    send(first);
    expect(cardText(await run(press('o1')))).toMatch(cooldownText);
    vi.spyOn(Date, 'now').mockReturnValue(now + 60 * 60_000);
    const second = press('o1');
    expect(cardText(await run(second))).toBe(exportMessages.running);
    held.resolve();
    await vi.waitFor(() => expect(fileOf(shown(first))).toBeDefined());
  });
});
