import { container } from '@sapphire/framework';
import {
  ApplicationCommandOptionType,
  Events,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { giveaways } from '../src/db/schema.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { activeGiveaways } from '../src/features/giveaways/store.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import {
  answerOf,
  type GiveawayInteractionOptions,
  giveawayInteraction,
  ids,
  staffBits,
} from './support/giveaway-command.js';
import { openGiveaway } from './support/giveaways.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => true),
  logConfig: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const client = createClient(testEnv);

beforeAll(() => client.stores.load());
beforeEach(() => {
  container.db = testDatabase();
});
afterAll(() => client.destroy());
afterEach(() => closeDatabase(container.db));

interface OptionJson {
  name: string;
  description: string;
  type: number;
  required?: boolean;
  autocomplete?: boolean;
  choices?: { name: string; value: string }[];
  options?: OptionJson[];
}

function registered() {
  const builder = new SlashCommandBuilder();
  client.stores
    .get('commands')
    .get('giveaway')
    ?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (b: SlashCommandBuilder) => unknown) => build(builder),
    } as never);
  return builder.toJSON() as unknown as OptionJson;
}

/** Sends the interaction through the client and waits for its one answer. */
async function dispatch(options: GiveawayInteractionOptions) {
  const input = giveawayInteraction({ ...options, client });
  client.emit(Events.InteractionCreate, input as never);
  await vi.waitFor(() =>
    expect(
      input.reply.mock.calls.length +
        input.editReply.mock.calls.length +
        input.respond.mock.calls.length,
    ).toBe(1),
  );
  return input;
}

function add(channelId: string, prize: string) {
  const now = Date.now();
  const count = container.db.select().from(giveaways).all().length;
  return openGiveaway(
    container.db,
    ids.guild,
    channelId,
    `70000000000000000${count}`,
    prize,
    ids.other,
    now + 60_000,
    now,
  );
}

describe('/giveaway registration', () => {
  it('has every subcommand, required options first and an autocompleted id', () => {
    const json = registered();
    const subs = json.options ?? [];
    expect(subs.map((sub) => sub.name)).toEqual([
      'create',
      'drop',
      'end',
      'cancel',
      'reroll',
      'edit',
      'entrants',
      'remove',
      'info',
      'list',
    ]);
    for (const sub of subs) {
      const options = sub.options ?? [];
      expect(options.length, sub.name).toBeLessThanOrEqual(25);
      const firstOptional = options.findIndex((option) => !option.required);
      if (firstOptional >= 0) {
        expect(
          options.slice(firstOptional).every((option) => !option.required),
          sub.name,
        ).toBe(true);
      }
      for (const option of options) {
        expect(option.description.length, `${sub.name} ${option.name}`).toBeLessThanOrEqual(100);
        if (option.name === 'id') {
          expect(option).toMatchObject({
            type: ApplicationCommandOptionType.String,
            required: true,
            autocomplete: true,
          });
        }
      }
    }
    const create = subs[0]?.options ?? [];
    expect(create.map((option) => option.name)).toEqual([
      'prize',
      'duration',
      'winners',
      'channel',
      'description',
      'required-roles',
      'role-match',
      'bypass-roles',
      'blocked-roles',
      'bonus',
      'min-account-age',
      'min-server-time',
      'boosters-only',
      'claim-within',
      'coins',
      'ping',
      'winner-role',
      'sponsor',
      'start-in',
      'repeat',
      'loyalty',
    ]);
    const drop = subs[1]?.options ?? [];
    expect(drop.filter((option) => option.required).map((option) => option.name)).toEqual([
      'prize',
    ]);
    expect(drop.map((option) => option.name)).not.toContain('claim-within');
    expect(drop.map((option) => option.name)).not.toContain('loyalty');
    const choices = (sub: number, name: string) =>
      subs[sub]?.options?.find((option) => option.name === name)?.choices?.map((c) => c.value);
    expect(choices(0, 'repeat')).toEqual(['daily', 'weekly', 'monthly']);
    expect(choices(0, 'role-match')).toEqual(['any', 'all']);
    expect(choices(5, 'repeat')).toEqual(['off', 'daily', 'weekly', 'monthly']);
    expect(choices(9, 'status')).toEqual(['running', 'scheduled', 'ended']);
  });
});

describe('/giveaway through the client', () => {
  it('refuses to create or cancel for a staff member anti-nuke quarantined', async () => {
    const pending = add(ids.channel, 'Visible');
    beginQuarantine(container.db, { guildId: ids.guild, userId: ids.host, roleIds: [], now: 1 });
    for (const options of [
      { subcommand: 'create', options: { prize: 'Nitro', duration: '1 day' } },
      { subcommand: 'cancel', options: { id: String(pending.id) } },
    ]) {
      const input = await dispatch(options);
      expect(answerOf(input).text).toContain('Anti-nuke quarantined you');
    }
    expect(activeGiveaways(container.db, ids.guild).map((row) => row.id)).toEqual([pending.id]);
  });

  it('only lets staff who can view and manage messages at the server and in the channel manage', async () => {
    const pending = add(ids.channel, 'Visible');
    const hidden = 'There is no giveaway #1 you can manage in this server.';
    for (const [guildPermissions, channelPermission, expected] of [
      [PermissionFlagsBits.ViewChannel, staffBits, 'Only server staff'],
      [staffBits, PermissionFlagsBits.ViewChannel, hidden],
      // Discord hides a channel the member can't view, whatever else they may do in it.
      [staffBits, PermissionFlagsBits.ManageMessages, hidden],
      // Staff get the prompt: nothing is cancelled until they confirm it.
      [staffBits, staffBits, 'Cancel giveaway #1?'],
    ] as const) {
      const input = await dispatch({
        subcommand: 'cancel',
        options: { id: String(pending.id) },
        guildPermissions,
        channelPermissions: { [ids.channel]: channelPermission },
      });
      expect(answerOf(input).text).toContain(expected);
    }
    expect(activeGiveaways(container.db, ids.guild).map((row) => row.id)).toEqual([pending.id]);
  });

  it('cancels through the prompt’s Confirm button', async () => {
    const pending = add(ids.channel, 'Visible');
    const input = await dispatch({ subcommand: 'cancel', options: { id: String(pending.id) } });
    const [customId] = cardButtons(input.reply.mock.calls[0]?.[0]);
    const press = {
      ...giveawayInteraction({ subcommand: '', client }),
      customId,
      message: { id: 'm1' },
      isChatInputCommand: () => false,
      isMessageComponent: () => true,
      isButton: () => true,
      isAnySelectMenu: () => false,
      isStringSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      update: vi.fn(async (_payload: unknown) => undefined),
      deferUpdate: vi.fn(async () => undefined),
    };
    client.emit(Events.InteractionCreate, press as never);
    await vi.waitFor(() => expect(press.editReply).toHaveBeenCalledTimes(1));
    expect(cardText(press.editReply.mock.calls[0]?.[0])).toBe('Giveaway #1 cancelled.');
    expect(activeGiveaways(container.db, ids.guild)).toEqual([]);
  });

  it('creates a giveaway for staff, privately', async () => {
    const input = await dispatch({
      subcommand: 'create',
      options: { prize: 'Nitro 1 month', duration: '12 hours' },
    });
    expect(answerOf(input)).toEqual({
      text: `Giveaway #1 queued: it will open in <#${ids.channel}> in a moment.`,
      ephemeral: true,
    });
    expect(container.db.select().from(giveaways).all()).toMatchObject([
      { prize: 'Nitro 1 month', status: 'publishing', creationId: input.id },
    ]);
  });

  it('lists only giveaways in channels the member can view and read, to anyone', async () => {
    add(ids.channel, 'Visible prize');
    add(ids.otherChannel, 'Private prize');
    const input = await dispatch({
      subcommand: 'list',
      guildPermissions: 0n,
      channelPermissions: {
        [ids.channel]: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory,
        [ids.otherChannel]: 0n,
      },
    });
    const { text, ephemeral } = answerOf(input);
    expect(ephemeral).toBe(true);
    expect(text).toContain('#1 · Visible prize');
    expect(text).not.toContain('Private prize');
  });

  it('autocompletes ids for staff only', async () => {
    add(ids.channel, 'Nitro 1 month');
    const staff = await dispatch({ subcommand: 'end', focused: { name: 'id', value: 'nit' } });
    expect(staff.respond).toHaveBeenCalledWith([
      { name: '#1 · Nitro 1 month (running)', value: '1' },
    ]);
    const member = await dispatch({
      subcommand: 'end',
      focused: { name: 'id', value: '' },
      guildPermissions: 0n,
    });
    expect(member.respond).toHaveBeenCalledWith([]);
  });
});
