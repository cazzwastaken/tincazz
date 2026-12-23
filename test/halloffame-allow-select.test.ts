import { container } from '@sapphire/framework';
import {
  ChannelType,
  ComponentType,
  Events,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import * as fc from 'fast-check';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  addHallAllowed,
  decodeAllowSelectId,
  encodeAllowSelectId,
  hallAllowedChannels,
  hallOfFame,
  setHallChannel,
} from '../src/features/halloffame/index.js';
import { setHoneypot } from '../src/features/honeypot/index.js';
import { settingsNeedsManageServer } from '../src/features/settings/cards.js';
import { setLogChannel } from '../src/features/settings/index.js';
import { testEnv } from './support/env.js';
import { installNativeHallRunner, stubHallRunner } from './support/hall-runner-stub.js';
import { makeChatInput, makeSelect } from './support/interaction.js';

let client: ReturnType<typeof createClient>;
let uninstall: () => void;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  uninstall = installNativeHallRunner(stubHallRunner());
});

afterEach(() => uninstall());

function configLog() {
  setLogChannel(container.db, '2', 'config', '60', 1);
  const log = { id: '60', isSendable: () => true, send: vi.fn(async () => ({ id: 'm' })) };
  client.channels.cache.set('60', log as never);
  return log;
}

async function command(sub: 'allow' | 'disallow') {
  const interaction = makeChatInput(client, {
    commandName: 'settings',
    userId: '9',
    subcommand: sub,
    subcommandGroup: 'halloffame',
  });
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalled());
  const [reply] = interaction.reply.mock.calls[0] as unknown as [
    { flags: number; components: { toJSON(): unknown }[] },
  ];
  return { flags: reply.flags, card: JSON.stringify(reply.components[0]?.toJSON()) };
}

function select(
  customId: string,
  values: string[],
  { userId = '9', permissions = PermissionsBitField.All, categories = [] as string[] } = {},
) {
  return Object.assign(makeSelect(client, { customId, userId, values }), {
    isStringSelectMenu: () => false,
    isChannelSelectMenu: () => true,
    isRoleSelectMenu: () => false,
    memberPermissions: new PermissionsBitField(permissions),
    channels: new Map(
      values.map((id) => [
        id,
        {
          id,
          type: categories.includes(id) ? ChannelType.GuildCategory : ChannelType.GuildText,
        },
      ]),
    ),
  });
}

async function pick(interaction: ReturnType<typeof select>) {
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() =>
    expect(interaction.update.mock.calls.length + interaction.reply.mock.calls.length).toBe(1),
  );
  return JSON.stringify(
    [...interaction.update.mock.calls, ...interaction.reply.mock.calls][0]?.[0],
  );
}

describe.each([
  ['allow', 'add'],
  ['disallow', 'remove'],
] as const)('/settings halloffame %s without a channel', (sub, action) => {
  it('privately offers a multi-channel select only its invoker can use', async () => {
    const result = await command(sub);
    expect(result.flags & 64).toBe(64);
    expect(result.card).toContain(`"custom_id":"${encodeAllowSelectId(action, '9')}"`);
    expect(result.card).toContain(`"type":${ComponentType.ChannelSelect}`);
    expect(result.card).toContain('"max_values":25');
    expect(result.card).toContain('No channels are allowed: nothing is posted.');
    expect(hallAllowedChannels(container.db, '2')).toEqual([]);
  });
});

describe('the allow select', () => {
  const add = encodeAllowSelectId('add', '9');
  const remove = encodeAllowSelectId('remove', '9');

  it('allows every picked channel, logs each and reports the ones it skipped', async () => {
    const log = configLog();
    setHallChannel(container.db, '2', '70', 1);
    setHoneypot(container.db, '2', '71', 'card', 1);
    addHallAllowed(container.db, '2', '80', 1);
    const text = await pick(select(add, ['70', '71', '80', '81', '82'], { categories: ['82'] }));
    expect(hallAllowedChannels(container.db, '2')).toEqual(['80', '81', '82']);
    expect(text).toContain('Allowed <#81>, <#82>.');
    expect(text).toContain('A category covers every channel in it and their threads.');
    expect(text).not.toContain('no Hall of Fame channel yet');
    expect(text).toContain('Already allowed: <#80>.');
    expect(text).toContain(
      'Not added, the Hall of Fame never posts from the hall or honeypot channel: <#70>, <#71>.',
    );
    expect(text).toContain('Allowed (3/50)');
    await vi.waitFor(() => expect(log.send).toHaveBeenCalledTimes(2));
    const logged = JSON.stringify(log.send.mock.calls);
    expect(logged).toContain('<@9> allowed the Hall of Fame to post messages from <#81>');
    expect(logged).toContain('<@9> allowed the Hall of Fame to post messages from <#82>');
  });

  it('says a hall channel is still needed when none is set', async () => {
    const text = await pick(select(add, ['81']));
    expect(text).toContain('Allowed <#81>.');
    expect(text).toContain('There is no Hall of Fame channel yet');
  });

  it('stops at the cap and says which did not fit', async () => {
    for (let i = 0; i < hallOfFame.maxAllowedChannels - 1; i++) {
      addHallAllowed(container.db, '2', `c${i}`, i);
    }
    const text = await pick(select(add, ['81', '82']));
    expect(hallAllowedChannels(container.db, '2')).toHaveLength(hallOfFame.maxAllowedChannels);
    expect(text).toContain('Allowed <#81>.');
    expect(text).toContain('Not added, the limit is 50: <#82>.');
  });

  it('disallows every picked channel and reports the ones that were not allowed', async () => {
    const log = configLog();
    addHallAllowed(container.db, '2', '80', 1);
    addHallAllowed(container.db, '2', '81', 2);
    const text = await pick(select(remove, ['80', '81', '82']));
    expect(hallAllowedChannels(container.db, '2')).toEqual([]);
    expect(text).toContain('No longer allowed: <#80>, <#81>.');
    expect(text).toContain('their posts already in the hall stay but are no longer updated');
    expect(text).toContain("Weren't allowed: <#82>.");
    expect(text).toContain('No channels are allowed: nothing is posted.');
    await vi.waitFor(() => expect(log.send).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(log.send.mock.calls)).toContain(
      '<@9> stopped the Hall of Fame posting messages from <#80>',
    );
  });

  it.each([
    ['someone else', { userId: '8' }],
    ['a member without Manage Server', { permissions: PermissionFlagsBits.SendMessages }],
  ])('refuses %s', async (_name, who) => {
    const interaction = select(add, ['81'], who);
    const text = await pick(interaction);
    expect(interaction.update).not.toHaveBeenCalled();
    expect(text).toContain(settingsNeedsManageServer);
    expect(hallAllowedChannels(container.db, '2')).toEqual([]);
  });

  it.each(['hx:add:9', 'he:add:9', 'hx:remove:9', 'ha:add:9:extra', 'ha:allow:9'])(
    'ignores a select it did not encode (%s)',
    async (customId) => {
      const interaction = select(customId, ['81']);
      client.emit(Events.InteractionCreate, interaction as never);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(interaction.update).not.toHaveBeenCalled();
      expect(hallAllowedChannels(container.db, '2')).toEqual([]);
    },
  );
});

describe('allow select IDs', () => {
  it('round-trip', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom('add' as const, 'remove' as const),
        fc.stringMatching(/^\d{1,20}$/),
        (action, userId) => {
          expect(decodeAllowSelectId(encodeAllowSelectId(action, userId))).toEqual({
            action,
            userId,
          });
        },
      ),
    );
  });

  it('never throws and only accepts what it encodes', async () => {
    await fc.assert(
      fc.property(fc.string(), (raw) => {
        const id = decodeAllowSelectId(raw);
        if (id) expect(encodeAllowSelectId(id.action, id.userId)).toBe(raw);
      }),
    );
  });

  it('only decodes the ha: prefix', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{1,3}$/).filter((prefix) => prefix !== 'ha'),
        fc.constantFrom('add', 'remove'),
        fc.stringMatching(/^\d{1,20}$/),
        (prefix, action, userId) => {
          expect(decodeAllowSelectId(`${prefix}:${action}:${userId}`)).toBeUndefined();
        },
      ),
    );
  });
});
