import { container } from '@sapphire/framework';
import { Events, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { addAlwaysRole, whenRunsIdle } from '../src/features/roles/index.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';
import { commandGuild } from './support/role-command.js';
import { resetRoleWorld, settle } from './support/roles.js';

let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof resetRoleWorld>;
let guildSeq = 300;
let guildId: string;
let world: ReturnType<typeof commandGuild>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  // Runs are module state: one guild per test.
  guildId = String(guildSeq++);
  send = resetRoleWorld(client, guildId);
  world = commandGuild(guildId);
});

async function run(
  sub: string,
  options: Record<string, unknown> = {},
  extras: { permissions?: bigint } = {},
) {
  const interaction = makeChatInput(client, {
    commandName: 'role',
    userId: '9',
    guildId,
    subcommand: sub,
    options: { role: world.roles.get('10'), user: makeUser('5'), ...options },
    guild: world.guild,
    ...extras,
  });
  client.emit(Events.InteractionCreate, interaction as never);
  await settle();
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  expect(interaction.reply).not.toHaveBeenCalled();
  return JSON.stringify(interaction.editReply.mock.calls[0]);
}

const logs = () => JSON.stringify(send.mock.calls);
const untouched = () => {
  expect(world.target.roles.add).not.toHaveBeenCalled();
  expect(world.target.roles.remove).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
};

describe('/role permissions', () => {
  it.each(['add', 'remove', 'add-all', 'remove-all'])(
    'refuses %s without guild-wide Manage Roles, whatever the channel allows',
    async (sub) => {
      world.join('9', { permissions: 0n });
      const text = await run(sub);
      expect(text).toContain('You need the Manage Roles permission');
      untouched();
    },
  );

  it.each(['add', 'remove', 'add-all', 'remove-all'])(
    'refuses %s from a staff member anti-nuke quarantined, even one who kept Manage Roles',
    async (sub) => {
      beginQuarantine(container.db, { guildId, userId: '9', roleIds: [], now: 1 });
      const text = await run(sub);
      expect(text).toContain('Anti-nuke quarantined you');
      untouched();
    },
  );

  it('ignores a moderator permission the caller only has in this channel', async () => {
    const text = await run(
      'add',
      { role: world.roles.get('11') },
      { permissions: PermissionFlagsBits.ManageRoles | PermissionFlagsBits.BanMembers },
    );
    expect(text).toContain("That role grants moderator permissions you don't have.");
    untouched();
  });

  it('allows a moderator role the caller holds guild-wide', async () => {
    world.join('9', {
      permissions: PermissionFlagsBits.ManageRoles | PermissionFlagsBits.BanMembers,
    });
    await run('add', { role: world.roles.get('11') });
    expect(world.target.roles.add.mock.calls).toEqual([['11', 'role command by 9']]);
  });

  it('refuses when the caller cannot be fetched', async () => {
    world.fetch.mockRejectedValueOnce(new Error('nope'));
    expect(await run('add')).toContain("I couldn't check your permissions.");
    untouched();
  });

  it('force-fetches the caller and the target', async () => {
    await run('add');
    expect(world.fetch).toHaveBeenCalledWith({ user: '9', force: true });
    expect(world.fetch).toHaveBeenCalledWith({ user: '5', force: true });
  });

  it('refuses a role at or above an administrator who is not the owner', async () => {
    world.join('9', { highest: 2, permissions: PermissionFlagsBits.Administrator });
    expect(await run('add')).toContain('That role is at or above your highest role.');
    untouched();
  });

  it('uses current role permissions when the interaction role is stale', async () => {
    const previous = world.roles.get('10');
    if (!previous) throw new Error('missing test role');
    world.roles.set('10', {
      ...previous,
      permissions: { bitfield: PermissionFlagsBits.BanMembers },
    });
    expect(await run('add', { role: previous })).toContain(
      "That role grants moderator permissions you don't have.",
    );
    untouched();
  });
});

describe('/role add and remove', () => {
  it('adds the role and logs it', async () => {
    expect(await run('add')).toContain('Gave <@&10> to <@5>.');
    expect(world.target.roles.add.mock.calls).toEqual([['10', 'role command by 9']]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(logs()).toContain('<@9> added <@&10> to <@5>');
  });

  it('removes the role and logs it', async () => {
    world.target.roles.cache.set('10', {});
    expect(await run('remove')).toContain('Removed <@&10> from <@5>.');
    expect(world.target.roles.remove.mock.calls).toEqual([['10', 'role command by 9']]);
    expect(logs()).toContain('<@9> removed <@&10> from <@5>');
  });

  it('says so when the member already has, or does not have, the role', async () => {
    expect(await run('remove')).toContain("<@5> doesn't have <@&10>.");
    untouched();
    world.target.roles.cache.set('10', {});
    expect(await run('add')).toContain('<@5> already has <@&10>.');
    untouched();
  });

  it('says so when the user is not in the server', async () => {
    expect(await run('add', { user: makeUser('404') })).toContain(
      "That user isn't in this server.",
    );
    untouched();
  });

  it('reports an API rejection and logs nothing', async () => {
    world.target.roles.add.mockRejectedValue(new Error('Missing Permissions'));
    expect(await run('add')).toContain("I couldn't add <@&10>");
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses to remove an always-role from a human but not from a bot', async () => {
    addAlwaysRole(container.db, guildId, '10', 1);
    world.target.roles.cache.set('10', {});
    expect(await run('remove')).toContain('That role is an always-role.');
    untouched();

    const bot = world.join('6', { bot: true, held: ['10'] });
    expect(await run('remove', { user: makeUser('6', true) })).toContain('Removed <@&10>');
    expect(bot.roles.remove).toHaveBeenCalledTimes(1);
  });
});

describe('/role add-all and remove-all', () => {
  const noLog = 'No mod log is set, so set one with `/settings logs set` to see it.';

  it('starts a run on humans by default', async () => {
    const other = world.join('6', { bot: true });
    const text = await run('add-all');
    expect(text).toContain('Started. The mod log shows the result.');
    expect(text).not.toContain(noLog);
    await whenRunsIdle(guildId);
    expect(world.target.roles.add.mock.calls).toEqual([['10', 'role command by 9']]);
    expect(other.roles.add).not.toHaveBeenCalled();
  });

  it('removes from the chosen target', async () => {
    const bot = world.join('6', { bot: true, held: ['10'] });
    world.target.roles.cache.set('10', {});
    await run('remove-all', { target: 'bots' });
    await whenRunsIdle(guildId);
    expect(bot.roles.remove).toHaveBeenCalledTimes(1);
    expect(world.target.roles.remove).not.toHaveBeenCalled();
  });

  it('mentions a missing mod log', async () => {
    setLogChannel(container.db, guildId, 'mod', null, 2);
    expect(await run('add-all')).toContain(noLog);
    await whenRunsIdle(guildId);
  });

  it('refuses while a run is going', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.target.roles.add.mockImplementation(() => gate);
    await run('add-all');
    expect(await run('add-all')).toContain(
      'A role run is already going in this server. Try again when it finishes.',
    );
    release();
    await whenRunsIdle(guildId);
  });

  it('refuses a moderator role even for an administrator', async () => {
    world.join('9', { permissions: PermissionFlagsBits.Administrator });
    expect(await run('add-all', { role: world.roles.get('11') })).toContain(
      'That role has moderator permissions',
    );
    untouched();
  });

  it('refuses to remove an always-role from everyone', async () => {
    addAlwaysRole(container.db, guildId, '10', 1);
    expect(await run('remove-all', { target: 'bots' })).toContain('That role is an always-role.');
    untouched();
  });
});
