import { container } from '@sapphire/framework';
import { DiscordAPIError, Events, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  claimHoneypotRename,
  honeypotConfig,
  honeypotNames,
  honeypotNaming,
  honeypotRotationReply,
  setHoneypot,
  setHoneypotRotation,
  setHoneypotRotationBlocked,
} from '../src/features/honeypot/index.js';
import { ModerationDispatchRefused } from '../src/features/moderation/rest.js';
import { setLogChannel } from '../src/features/settings/index.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeMe } from './support/interaction.js';

const renameBits = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels;

let client: ReturnType<typeof createClient>;
let log: { id: string; isSendable: () => boolean; send: ReturnType<typeof vi.fn> };

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  setHoneypot(container.db, '2', '70', 'card-1', 1);
  setLogChannel(container.db, '2', 'config', '60', 1);
  log = { id: '60', isSendable: () => true, send: vi.fn(async () => ({ id: 'log' })) };
  client.channels.cache.set('60', log as never);
});

afterEach(() => vi.restoreAllMocks());

function setup({ staff = renameBits, bot = renameBits, name = 'do-not-post' } = {}) {
  const me = makeMe();
  const channel = {
    id: '70',
    name,
    // Staff and the bot are checked separately in the honeypot channel.
    permissionsFor: (who: unknown) => new PermissionsBitField(who === me ? bot : staff),
    setName: vi.fn(async (name: string, _reason?: string) => ({ name })),
  };
  const guild = {
    id: '2',
    ownerId: '0',
    channels: { cache: new Map([['70', channel]]) },
    roles: { cache: new Map() },
    members: { me, cache: new Map(), fetch: async () => null },
  };
  return { channel, guild };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(sub: string, options: Record<string, unknown>, guild: unknown) {
  const interaction = makeChatInput(client, {
    commandName: 'settings',
    userId: '9',
    subcommandGroup: 'honeypot',
    subcommand: sub,
    options,
    guild,
    permissions: PermissionFlagsBits.ManageGuild,
  });
  client.emit(Events.InteractionCreate, interaction as never);
  await wait(100);
  const calls = [...interaction.reply.mock.calls, ...interaction.editReply.mock.calls];
  return { text: JSON.stringify(calls), interaction };
}

const logged = () => JSON.stringify(log.send.mock.calls);

describe('/settings honeypot rename', () => {
  it('renames to a name from the list, privately, and logs it', async () => {
    const { channel, guild } = setup();
    const { text, interaction } = await run('rename', {}, guild);
    const [name] = channel.setName.mock.calls[0] as [string];
    expect(honeypotNames).toContain(name);
    expect(name).not.toBe('do-not-post');
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: 64 });
    expect(text).toContain(`Renamed the honeypot <#70> to **#${name}**`);
    expect(honeypotNaming(container.db, '2').renamedAt).toBeGreaterThan(0);
    await wait(50);
    expect(logged()).toContain('<@9> renamed the honeypot <#70>');
    expect(logged()).toContain('Previously **#do-not-post**');
  });

  it('uses and normalizes a given name, and refuses a bad one before anything else', async () => {
    const { channel, guild } = setup();
    await run('rename', { name: 'Quiet  Corner' }, guild);
    expect(channel.setName).toHaveBeenCalledWith(
      'quiet-corner',
      expect.stringContaining('/settings'),
    );
    const bad = await run('rename', { name: 'no@everyone' }, setup().guild);
    expect(bad.text).toContain('Use letters, numbers, dashes');
  });

  it('ends a blocked rotation episode once a manual rename works', async () => {
    setHoneypotRotationBlocked(container.db, '2', true, 1);
    const { guild } = setup();
    const failed = setup();
    failed.channel.setName.mockRejectedValueOnce(new ModerationDispatchRefused('limited'));
    await run('rename', {}, failed.guild);
    expect(honeypotNaming(container.db, '2').blocked).toBe(true);
    await run('rename', {}, guild);
    expect(honeypotNaming(container.db, '2').blocked).toBe(false);
  });

  it('reports and logs the name Discord saved', async () => {
    const { channel, guild } = setup();
    channel.setName.mockResolvedValueOnce({ name: 'quiet-corner-2' });
    const { text } = await run('rename', { name: 'quiet-corner' }, guild);
    expect(text).toContain('to **#quiet-corner-2**');
    await wait(0);
    expect(logged()).toContain('quiet-corner-2');
  });

  it('does not claim a rename when Discord kept the old name, and gives the claim back', async () => {
    const { channel, guild } = setup({ name: 'quiet-corner' });
    channel.setName.mockResolvedValueOnce({ name: 'quiet-corner' });
    const { text } = await run('rename', { name: 'calm-corner' }, guild);
    expect(text).toContain('already called **#quiet-corner**');
    expect(text).not.toContain('Renamed');
    expect(honeypotNaming(container.db, '2').renamedAt).toBeUndefined();
    await wait(0);
    expect(logged()).not.toContain('calm-corner');
  });

  it('says so when the name would not change', async () => {
    const { channel, guild } = setup({ name: 'quiet-corner' });
    const { text } = await run('rename', { name: 'quiet-corner' }, guild);
    expect(text).toContain('already called **#quiet-corner**');
    expect(channel.setName).not.toHaveBeenCalled();
  });

  it('needs Manage Channels for staff and for the bot in the honeypot', async () => {
    const staff = setup({ staff: PermissionFlagsBits.ViewChannel });
    expect((await run('rename', {}, staff.guild)).text).toContain(
      'You need the Manage Channels permission in <#70>',
    );
    const bot = setup({ bot: PermissionFlagsBits.ViewChannel });
    expect((await run('rename', {}, bot.guild)).text).toContain(
      'I need View Channel and Manage Channels in <#70>',
    );
    expect(staff.channel.setName).not.toHaveBeenCalled();
    expect(bot.channel.setName).not.toHaveBeenCalled();
  });

  it('refuses within the cooldown and when no honeypot is set', async () => {
    const now = Date.now();
    claimHoneypotRename(container.db, '2', now - 1_000, 0);
    const { channel, guild } = setup();
    const { text } = await run('rename', {}, guild);
    expect(text).toContain('I last tried to rename the honeypot <t:');
    expect(text).toContain(
      `try again <t:${Math.floor((now - 1_000 + honeypotConfig.renameCooldownMs) / 1000)}:R>`,
    );
    expect(channel.setName).not.toHaveBeenCalled();
    container.db = openDatabase(':memory:');
    expect((await run('rename', {}, guild)).text).toContain("The honeypot isn't set.");
  });

  it('gives the claim back when the reply cannot be deferred, renaming nothing', async () => {
    const { channel, guild } = setup();
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      subcommandGroup: 'honeypot',
      subcommand: 'rename',
      options: {},
      guild,
      permissions: PermissionFlagsBits.ManageGuild,
    });
    interaction.deferReply.mockRejectedValue(new Error('Unknown interaction'));
    client.emit(Events.InteractionCreate, interaction as never);
    await wait(100);
    expect(interaction.deferReply).toHaveBeenCalled();
    expect(channel.setName).not.toHaveBeenCalled();
    expect(honeypotNaming(container.db, '2').renamedAt).toBeUndefined();
    // The next try is not held back by the cooldown.
    expect((await run('rename', {}, guild)).text).toContain('Renamed the honeypot <#70>');
  });

  it('gives the claim back when Discord rate limits the rename', async () => {
    const { channel, guild } = setup();
    channel.setName.mockRejectedValue(new ModerationDispatchRefused('limited'));
    const { text } = await run('rename', {}, guild);
    expect(text).toContain('Discord is limiting renames of <#70> right now');
    expect(honeypotNaming(container.db, '2').renamedAt).toBeUndefined();
    await wait(50);
    expect(log.send).not.toHaveBeenCalled();
  });
});

it('gives the claim back when Discord refuses the rename', async () => {
  const { channel, guild } = setup();
  channel.setName.mockRejectedValue(
    new DiscordAPIError(
      { code: 50013, message: 'Missing Permissions' },
      50013,
      403,
      'PATCH',
      '/x',
      {},
    ),
  );
  const { text } = await run('rename', {}, guild);
  expect(text).toContain('Discord refused to rename <#70>');
  expect(honeypotNaming(container.db, '2').renamedAt).toBeUndefined();
});

describe('/settings honeypot rotate', () => {
  it('turns rotation on, re-arms the alert, logs it and says when the next name comes', async () => {
    setHoneypotRotationBlocked(container.db, '2', true, 1);
    const { guild } = setup();
    const { text } = await run('rotate', { every: 'daily' }, guild);
    expect(text).toContain('new name from the list every day, the next one within the hour');
    expect(honeypotNaming(container.db, '2')).toMatchObject({ rotation: 'daily', blocked: false });
    await wait(50);
    expect(logged()).toContain("<@9> set the honeypot's name rotation to **daily**");
  });

  it('refuses rotation where it could not rename, but always allows turning it off', async () => {
    const { guild } = setup({ bot: PermissionFlagsBits.ViewChannel });
    expect((await run('rotate', { every: 'weekly' }, guild)).text).toContain('Manage Channels');
    expect(honeypotNaming(container.db, '2').rotation).toBe('off');
    setHoneypotRotation(container.db, '2', 'weekly', 1);
    expect((await run('rotate', { every: 'off' }, guild)).text).toContain('Stopped renaming');
    expect(honeypotNaming(container.db, '2').rotation).toBe('off');
  });

  it('says when nothing changes', async () => {
    const { guild } = setup();
    expect((await run('rotate', { every: 'off' }, guild)).text).toContain("name doesn't rotate");
    setHoneypotRotation(container.db, '2', 'weekly', 1);
    setHoneypotRotationBlocked(container.db, '2', true, 1);
    expect((await run('rotate', { every: 'weekly' }, guild)).text).toContain(
      'already gets a new name every week',
    );
    // Nothing written: a blocked rotation keeps its alert state.
    expect(honeypotNaming(container.db, '2').blocked).toBe(true);
    await wait(0);
    expect(logged()).not.toContain('rotation');
  });
});

describe('honeypotRotationReply', () => {
  it('dates the next rename from the last one', () => {
    const day = 86_400_000;
    expect(honeypotRotationReply('daily', 10 * day, 10 * day + 1_000)).toContain(
      `around <t:${(11 * day) / 1000}:R>`,
    );
    expect(honeypotRotationReply('weekly', 0, 30 * day)).toContain('within the hour');
  });
});
