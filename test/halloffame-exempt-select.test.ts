import { container } from '@sapphire/framework';
import {
  ChannelType,
  ComponentType,
  Events,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import fc from 'fast-check';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  addHallExempt,
  decodeExemptSelectId,
  encodeExemptSelectId,
  hallExemptChannels,
  hallOfFame,
  setHallChannel,
} from '../src/features/halloffame/index.js';
import { settingsNeedsManageServer } from '../src/features/settings/cards.js';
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

async function command(sub: 'exempt' | 'unexempt') {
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
  ['exempt', 'add'],
  ['unexempt', 'remove'],
] as const)('/settings halloffame %s without a channel', (sub, action) => {
  it('privately offers a multi-channel select', async () => {
    const result = await command(sub);
    expect(result.flags & 64).toBe(64);
    expect(result.card).toContain(`"custom_id":"${encodeExemptSelectId(action, '9')}"`);
    expect(result.card).toContain(`"type":${ComponentType.ChannelSelect}`);
    expect(result.card).toContain('"max_values":25');
    expect(hallExemptChannels(container.db, '2')).toEqual([]);
  });
});

describe('the exempt select', () => {
  const add = encodeExemptSelectId('add', '9');
  const remove = encodeExemptSelectId('remove', '9');

  it('exempts every picked channel and reports the ones it skipped', async () => {
    setHallChannel(container.db, '2', '70', 1);
    addHallExempt(container.db, '2', '80', 1);
    const text = await pick(select(add, ['70', '80', '81', '82'], { categories: ['82'] }));
    expect(hallExemptChannels(container.db, '2')).toEqual(['80', '81', '82']);
    expect(text).toContain('Exempted <#81>, <#82>.');
    expect(text).toContain('Already exempt: <#80>.');
    expect(text).toContain('Always ignored anyway: <#70>.');
    expect(text).toContain('Exempt (3/50)');
  });

  it('stops at the cap and says which did not fit', async () => {
    for (let i = 0; i < hallOfFame.maxExemptChannels - 1; i++) {
      addHallExempt(container.db, '2', `c${i}`, i);
    }
    const text = await pick(select(add, ['81', '82']));
    expect(hallExemptChannels(container.db, '2')).toHaveLength(hallOfFame.maxExemptChannels);
    expect(text).toContain('Exempted <#81>.');
    expect(text).toContain('Not added, the limit is 50: <#82>.');
  });

  it('unexempts every picked channel and reports the ones that were not exempt', async () => {
    addHallExempt(container.db, '2', '80', 1);
    addHallExempt(container.db, '2', '81', 2);
    const text = await pick(select(remove, ['80', '81', '82']));
    expect(hallExemptChannels(container.db, '2')).toEqual([]);
    expect(text).toContain('No longer exempt: <#80>, <#81>.');
    expect(text).toContain("Weren't exempt: <#82>.");
  });

  it.each([
    ['someone else', { userId: '8' }],
    ['a member without Manage Server', { permissions: PermissionFlagsBits.SendMessages }],
  ])('refuses %s', async (_name, who) => {
    const interaction = select(add, ['81'], who);
    const text = await pick(interaction);
    expect(interaction.update).not.toHaveBeenCalled();
    expect(text).toContain(settingsNeedsManageServer);
    expect(hallExemptChannels(container.db, '2')).toEqual([]);
  });
});

describe('exempt select IDs', () => {
  it('round-trip', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('add' as const, 'remove' as const),
        fc.stringMatching(/^\d{1,20}$/),
        (action, userId) => {
          expect(decodeExemptSelectId(encodeExemptSelectId(action, userId))).toEqual({
            action,
            userId,
          });
        },
      ),
    );
  });

  it('never throws and only accepts what it encodes', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const id = decodeExemptSelectId(raw);
        if (id) expect(encodeExemptSelectId(id.action, id.userId)).toBe(raw);
      }),
    );
  });
});
