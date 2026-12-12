import { container } from '@sapphire/framework';
import {
  ChannelType,
  Events,
  MessageFlags,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import {
  appealsChannelId,
  attachAppealCard,
  claimAppeal,
  decideAppeal,
  setAppealsChannel,
} from '../src/features/appeals/store.js';
import { gatePanel, joinGate, setGateAge, setJoinGate } from '../src/features/gate/index.js';
import { hallSettings } from '../src/features/halloffame/store.js';
import { honeypot } from '../src/features/honeypot/store.js';
import { addAlwaysRole } from '../src/features/roles/index.js';
import {
  addAutoRole,
  logChannelId,
  setJackpotRole,
  setLogChannel,
} from '../src/features/settings/store.js';
import { deferred } from './support/deferred.js';
import { testEnv } from './support/env.js';
import { makeChatInput } from './support/interaction.js';
import { commandGuild } from './support/role-command.js';
import { resetRoleWorld, settle } from './support/roles.js';

let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof resetRoleWorld>;
let guildSeq = 700;
let guildId: string;
let world: ReturnType<typeof commandGuild>;
const staff =
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.KickMembers;
const everyone = { id: 'everyone' };

function gateChannel(id: string, allowed = true) {
  const edit = vi.fn(async (_message: unknown) => ({}));
  const channel = {
    id,
    guildId,
    type: ChannelType.GuildText,
    isSendable: () => true,
    permissionsFor: (who?: unknown) =>
      new PermissionsBitField(allowed && who !== everyone ? PermissionsBitField.All : 0n),
    send: vi.fn(async (_message: unknown) => ({ id: `panel-${id}`, edit })),
    messages: {
      edit,
      delete: vi.fn(async () => undefined),
    },
  };
  client.channels.cache.set(id, channel as never);
  world.guild.channels.cache.set(id, channel);
  return channel;
}

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  guildId = String(guildSeq++);
  send = resetRoleWorld(client, guildId);
  world = commandGuild(guildId);
  Object.assign(world.guild.roles, { everyone });
  world.join('9', { permissions: staff, highest: 6 });
});

async function run(sub: string, options: Record<string, unknown> = {}) {
  const interaction = makeChatInput(client, {
    commandName: 'settings',
    userId: '9',
    guildId,
    subcommandGroup: 'gate',
    subcommand: sub,
    options,
    guild: world.guild,
  });
  client.emit(Events.InteractionCreate, interaction as never);
  await settle();
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  return JSON.stringify(interaction.editReply.mock.calls[0]);
}

function issueSetting(group: string, subcommand: string, options: Record<string, unknown>) {
  const interaction = makeChatInput(client, {
    commandName: 'settings',
    userId: '9',
    guildId,
    subcommandGroup: group,
    subcommand,
    options,
    guild: world.guild,
  });
  Object.assign(interaction, {
    member: {
      roles: { highest: { position: 6 } },
      permissions: new PermissionsBitField(PermissionsBitField.All),
    },
  });
  client.emit(Events.InteractionCreate, interaction as never);
  return interaction;
}

function suspendPost(channel: ReturnType<typeof gateChannel>) {
  let release!: () => void;
  channel.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ id: 'provisional', edit: channel.messages.edit });
      }),
  );
  return async () => {
    await vi.waitFor(() => expect(channel.send).toHaveBeenCalledOnce());
    return release;
  };
}

const logs = () => JSON.stringify(send.mock.calls);
const set = (channel = gateChannel('70'), role = world.roles.get('10')) =>
  run('set', { channel, role });

describe('/settings gate set', () => {
  it('posts the panel, saves the gate, logs it and explains what staff still do', async () => {
    const channel = gateChannel('70');
    const text = await set(channel);
    expect(channel.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(channel.send.mock.calls[0])).toContain('gate:verify');
    expect(joinGate(container.db, guildId)).toMatchObject({
      channelId: '70',
      roleId: '10',
      messageId: 'panel-70',
    });
    expect(text).toContain('Channel permissions are yours to set');
    expect(text).toContain('/role add-all');
    expect(text).not.toContain('Auto-roles and always-roles');
    expect(logs()).toContain('Join gate set');
  });

  it('warns that auto-roles and always-roles are still given on join', async () => {
    addAutoRole(container.db, guildId, '12', 'member', 1);
    expect(await set()).toContain('Auto-roles and always-roles are still given on join');
  });

  it('needs Manage Server and Manage Roles server-wide', async () => {
    world.join('9', { permissions: PermissionFlagsBits.ManageGuild });
    expect(await set()).toContain('Manage Roles');
    world.join('9', { permissions: PermissionFlagsBits.ManageRoles });
    expect(await set()).toContain('Manage Server');
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
  });

  it.each([
    ['a moderator role', () => world.roles.get('11'), 'moderator permissions'],
    [
      'an auto-role',
      () => {
        addAutoRole(container.db, guildId, '10', 'member', 1);
        return world.roles.get('10');
      },
      'is an auto-role',
    ],
    [
      'an always-role',
      () => {
        addAlwaysRole(container.db, guildId, '10', 1);
        return world.roles.get('10');
      },
      'is an always-role',
    ],
    [
      'the jackpot role',
      () => {
        setJackpotRole(container.db, guildId, '10', 1);
        return world.roles.get('10');
      },
      'jackpot role',
    ],
    [
      'a role at or above the admin',
      () => {
        world.join('9', { permissions: staff, highest: 2 });
        return world.roles.get('10');
      },
      'at or above your highest role',
    ],
    ['@everyone', () => ({ ...world.roles.get('10'), id: guildId }), '@everyone'],
  ] as const)('refuses %s as the verification role', async (_name, pick, why) => {
    const role = pick();
    if (role && role.id === guildId) world.roles.set(guildId, role as never);
    const channel = gateChannel('70');
    expect(await run('set', { channel, role })).toContain(why);
    expect(channel.send).not.toHaveBeenCalled();
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
  });

  it('refuses a role with a stricter-only moderation permission', async () => {
    world.roles.set('12', {
      ...world.roles.get('10'),
      id: '12',
      permissions: { bitfield: PermissionFlagsBits.ManageNicknames },
    } as never);
    const channel = gateChannel('70');
    expect(await run('set', { channel, role: world.roles.get('12') })).toContain(
      'moderator permissions',
    );
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('refuses a role that a channel overwrite gives moderator permissions', async () => {
    world.guild.channels.cache.set('75', {
      id: '75',
      permissionOverwrites: {
        cache: new Map([
          [
            '10',
            {
              id: '10',
              type: OverwriteType.Role,
              allow: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
            },
          ],
        ]),
      },
    });
    const channel = gateChannel('70');
    const text = await set(channel);
    expect(text).toContain('<#75>');
    expect(text).toContain('Manage Messages');
    expect(channel.send).not.toHaveBeenCalled();
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
  });

  it('refuses a log channel and a channel the bot cannot post in', async () => {
    setLogChannel(container.db, guildId, 'mod', '71', 1);
    expect(await set(gateChannel('71'))).toContain('is a log channel');
    expect(await set(gateChannel('72', false))).toContain('View Channel and Send Messages');
  });

  it.each(['current', 'closed', 'unresolved'] as const)(
    'refuses a channel with %s appeals even if the destination was moved or cleared',
    async (state) => {
      const db = container.db;
      const channel = gateChannel('70');
      setAppealsChannel(db, guildId, channel.id, 1);
      if (state !== 'current') {
        const appeal = claimAppeal(db, {
          guildId,
          caseId: 1,
          userId: '5',
          channelId: channel.id,
          text: 'An appeal',
          now: 2,
        });
        if (!appeal) throw new Error('Could not claim appeal');
        if (state === 'closed') {
          attachAppealCard(db, appeal, 'closed-appeal-card');
          decideAppeal(db, guildId, appeal.caseId, { status: 'denied', actorId: '9', now: 3 });
        }
        setAppealsChannel(db, guildId, state === 'closed' ? '71' : undefined, 4);
      }

      expect(await set(channel)).toContain('is used for ban appeals');
      expect(channel.send).not.toHaveBeenCalled();
      expect(joinGate(db, guildId).channelId).toBeUndefined();
    },
  );

  it('moves the panel and deletes the old one', async () => {
    const first = gateChannel('70');
    await set(first);
    const second = gateChannel('73');
    await set(second);
    expect(first.messages.delete).toHaveBeenCalledWith('panel-70');
    expect(joinGate(container.db, guildId).channelId).toBe('73');
    expect(logs()).toContain('Previously <#70>');
  });

  it.each([
    ['autorole', 'add', 'an auto-role'],
    ['alwaysrole', 'add', 'an always-role'],
    ['jackpot', 'set', 'the gamba jackpot role'],
  ])(
    'rechecks the role after posting if /settings %s %s commits first',
    async (group, sub, reason) => {
      const channel = gateChannel('70');
      const posted = suspendPost(channel);
      const role = world.roles.get('10');
      const gate = issueSetting('gate', 'set', { channel, role });
      const release = await posted();
      const other = issueSetting(group, sub, { role });
      await vi.waitFor(() =>
        expect(other.reply.mock.calls.length + other.editReply.mock.calls.length).toBe(1),
      );
      release();
      await vi.waitFor(() => expect(gate.editReply).toHaveBeenCalledOnce());
      expect(JSON.stringify(gate.editReply.mock.calls)).toContain(reason);
      expect(channel.messages.delete).toHaveBeenCalledWith('provisional');
      expect(joinGate(container.db, guildId).channelId).toBeUndefined();
    },
  );

  it('does not restore a panel that was cleared while its replacement was posting', async () => {
    const original = gateChannel('70');
    await set(original);
    const replacement = gateChannel('71');
    const posted = suspendPost(replacement);
    const move = issueSetting('gate', 'set', { channel: replacement, role: world.roles.get('10') });
    const release = await posted();
    await run('clear');
    release();
    await vi.waitFor(() => expect(move.editReply).toHaveBeenCalledOnce());
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
    expect(replacement.messages.delete).toHaveBeenCalledWith('provisional');
  });

  it('does not adopt a stale repair after the same channel gets a replacement panel', async () => {
    const channel = gateChannel('70');
    setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'old' }, 1);
    channel.messages.edit.mockRejectedValueOnce({ code: RESTJSONErrorCodes.UnknownMessage });
    const posted = suspendPost(channel);
    const repair = gatePanel.ensure(guildId);
    const release = await posted();
    setJoinGate(container.db, guildId, { channelId: '70', roleId: '12', messageId: 'updated' }, 2);
    release();
    expect(await repair).toBe('stale');
    expect(joinGate(container.db, guildId)).toMatchObject({ roleId: '12', messageId: 'updated' });
    expect(channel.messages.delete).toHaveBeenCalledWith('provisional');
  });

  it('keeps a changed age rule when the new panel is posted', async () => {
    const channel = gateChannel('70');
    const posted = suspendPost(channel);
    const gate = issueSetting('gate', 'set', { channel, role: world.roles.get('10') });
    const release = await posted();
    await run('age', { days: 17 });
    release();
    await vi.waitFor(() => expect(gate.editReply).toHaveBeenCalledOnce());
    expect(joinGate(container.db, guildId)).toMatchObject({ channelId: '70', minAgeDays: 17 });
  });
});

describe('/settings gate age', () => {
  it('turns the kick on and off, and logs both', async () => {
    expect(await run('age', { days: 7 })).toContain(
      'accounts younger than 7 days are kicked on join',
    );
    expect(joinGate(container.db, guildId)).toMatchObject({ minAgeDays: 7, ageAction: 'kick' });
    expect(await run('age', { days: 0 })).toContain('Join gate age check: off');
    expect(logs()).toContain('Join gate age check');
  });

  it('refuses block without a panel, and refreshes the panel with it', async () => {
    expect(await run('age', { days: 3, action: 'block' })).toContain('set the gate first');
    const channel = gateChannel('70');
    await set(channel);
    expect(await run('age', { days: 3, action: 'block' })).toContain("can't verify yet");
    expect(joinGate(container.db, guildId)).toMatchObject({ minAgeDays: 3, ageAction: 'block' });
  });

  it('refuses a staff member anti-nuke quarantined', async () => {
    beginQuarantine(container.db, { guildId, userId: '9', roleIds: [], now: 1 });
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      guildId,
      subcommandGroup: 'gate',
      subcommand: 'age',
      options: { days: 7 },
      guild: world.guild,
    });
    client.emit(Events.InteractionCreate, interaction as never);
    await settle();
    // Refused before anything is deferred or fetched.
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('Anti-nuke quarantined you');
    expect(joinGate(container.db, guildId).minAgeDays).toBe(0);
  });

  it('needs Kick Members to turn the kick on, but not to block or turn it off', async () => {
    world.join('9', {
      permissions: PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageRoles,
      highest: 6,
    });
    expect(await run('age', { days: 7 })).toContain('Kick Members');
    expect(joinGate(container.db, guildId).minAgeDays).toBe(0);
    setGateAge(container.db, guildId, 7, 'kick', 1);
    expect(await run('age', { days: 0 })).toContain('Join gate age check: off');
  });

  it('refuses a change that changes nothing', async () => {
    setGateAge(container.db, guildId, 5, 'kick', 1);
    expect(await run('age', { days: 5, action: 'kick' })).toContain('already');
  });
});

describe('/settings gate clear', () => {
  it('turns everything off, deletes the panel and reminds staff about the role', async () => {
    const channel = gateChannel('70');
    await set(channel);
    setGateAge(container.db, guildId, 5, 'kick', 1);
    const text = await run('clear');
    expect(text).toContain('Members keep <@&10>');
    expect(channel.messages.delete).toHaveBeenCalledWith('panel-70');
    expect(joinGate(container.db, guildId)).toMatchObject({ minAgeDays: 0 });
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
    expect(logs()).toContain('Join gate cleared');
    expect(await run('clear')).toContain("isn't set");
  });
});

describe('other features refuse the verification role', () => {
  beforeEach(() => {
    setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'm' }, 1);
  });

  async function settings(group: string, sub: string) {
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      guildId,
      subcommandGroup: group,
      subcommand: sub,
      options: { role: world.roles.get('10') },
      guild: world.guild,
    });
    Object.assign(interaction, { member: { roles: { highest: { position: 6 } } } });
    client.emit(Events.InteractionCreate, interaction as never);
    await settle();
    return JSON.stringify([interaction.reply.mock.calls, interaction.editReply.mock.calls]);
  }

  it.each([
    ['autorole', 'add', 'an auto-role'],
    ['alwaysrole', 'add', 'an always-role'],
    ['jackpot', 'set', 'the jackpot role'],
  ])('/settings %s %s', async (group, sub, as) => {
    expect(await settings(group, sub)).toContain(
      `the join gate's verification role, so it can't be ${as}`,
    );
  });
});

describe('other features refuse the gate channel', () => {
  beforeEach(() => {
    setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'm' }, 1);
  });

  async function settings(group: string, sub: string, options: Record<string, unknown>) {
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      guildId,
      subcommandGroup: group,
      subcommand: sub,
      options: { channel: gateChannel('70'), ...options },
      guild: world.guild,
    });
    client.emit(Events.InteractionCreate, interaction as never);
    await settle();
    return JSON.stringify([interaction.reply.mock.calls, interaction.editReply.mock.calls]);
  }

  it.each([
    ['logs', 'set', { type: 'mod' }, 'a log channel'],
    ['honeypot', 'set', {}, 'the honeypot'],
    ['halloffame', 'set', {}, 'the Hall of Fame channel'],
  ] as const)('/settings %s %s', async (group, sub, options, as) => {
    expect(await settings(group, sub, options)).toContain(
      `<#70> holds the join gate's Verify panel, so it can't be ${as}`,
    );
  });
});

describe.each([
  ['logs', { type: 'mod' }, () => logChannelId(container.db, guildId, 'mod')],
  ['honeypot', {}, () => honeypot(container.db, guildId).channelId],
  ['halloffame', {}, () => hallSettings(container.db, guildId).channelId],
] as const)('racing the join gate with %s', (group, options, assignedChannel) => {
  it.each([true, false])('commits only the winner (gate finishes first: %s)', async (gateFirst) => {
    world.guild.members.me.permissions.add(PermissionFlagsBits.BanMembers);
    const channel = gateChannel('70');
    const posted = suspendPost(channel);
    const role = world.roles.get('10');
    const first = gateFirst
      ? issueSetting(group, 'set', { channel, ...options })
      : issueSetting('gate', 'set', { channel, role });
    const release = await posted();
    const winner = gateFirst
      ? issueSetting('gate', 'set', { channel, role })
      : issueSetting(group, 'set', { channel, ...options });
    await vi.waitFor(() =>
      expect(winner.reply.mock.calls.length + winner.editReply.mock.calls.length).toBe(1),
    );
    release();
    await vi.waitFor(() =>
      expect(first.reply.mock.calls.length + first.editReply.mock.calls.length).toBe(1),
    );
    const refused = JSON.stringify([first.reply.mock.calls, first.editReply.mock.calls]);
    expect(refused).toContain(
      gateFirst ? 'holds the join gate' : "can't hold the verification panel",
    );
    expect(channel.messages.delete).toHaveBeenCalledExactlyOnceWith('provisional');
    expect(joinGate(container.db, guildId).channelId).toBe(gateFirst ? '70' : undefined);
    expect(assignedChannel() === '70').toBe(!gateFirst);
  });
});

describe('racing the join gate with appeals', () => {
  it('discards a provisional Verify panel if appeals claim the channel during the send', async () => {
    const channel = gateChannel('70');
    const posted = suspendPost(channel);
    const gate = issueSetting('gate', 'set', { channel, role: world.roles.get('10') });
    const release = await posted();
    const appeals = issueSetting('appeals', 'set', { channel });
    await vi.waitFor(() => expect(appeals.editReply).toHaveBeenCalledOnce());
    release();
    await vi.waitFor(() => expect(gate.editReply).toHaveBeenCalledOnce());

    expect(JSON.stringify(gate.editReply.mock.calls)).toContain('is used for ban appeals');
    expect(channel.messages.delete).toHaveBeenCalledExactlyOnceWith('provisional');
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
    expect(appealsChannelId(container.db, guildId)).toBe(channel.id);
  });

  it('refuses to set appeals if the Verify panel commits during the caller check', async () => {
    const channel = gateChannel('70');
    const caller = world.join('9', { permissions: staff, highest: 6 });
    const fetched = deferred<typeof caller>();
    world.fetch.mockReturnValueOnce(fetched.promise);
    const appeals = issueSetting('appeals', 'set', { channel });
    await vi.waitFor(() => expect(world.fetch).toHaveBeenCalledOnce());
    await set(channel);
    fetched.resolve(caller);
    await vi.waitFor(() => expect(appeals.editReply).toHaveBeenCalledOnce());

    expect(JSON.stringify(appeals.editReply.mock.calls)).toContain('holds the join gate');
    expect(joinGate(container.db, guildId).channelId).toBe(channel.id);
    expect(appealsChannelId(container.db, guildId)).toBeUndefined();
  });
});
