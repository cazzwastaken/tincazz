import { container } from '@sapphire/framework';
import {
  ChannelType,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import { appealsChannelId, claimAppeal, setAppealsChannel } from '../src/features/appeals/index.js';
import { setJoinGate } from '../src/features/gate/store.js';
import { testEnv } from './support/env.js';
import { makeChatInput } from './support/interaction.js';
import { commandGuild } from './support/role-command.js';
import { resetRoleWorld, settle } from './support/roles.js';

let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof resetRoleWorld>;
let guildSeq = 900;
let guildId: string;
let world: ReturnType<typeof commandGuild>;
const everyone = { id: 'everyone' };

/** A channel `@everyone` can (or can't) read, where the bot has every permission (or none). */
function appealsChannel(id: string, { open = false, bot = true } = {}) {
  const channel = {
    id,
    type: ChannelType.GuildText,
    permissionsFor: (who: unknown) =>
      who === everyone
        ? new PermissionsBitField(open ? PermissionFlagsBits.ViewChannel : 0n)
        : new PermissionsBitField(bot ? PermissionsBitField.All : 0n),
  };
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
  world.join('9', { permissions: PermissionFlagsBits.ManageGuild, highest: 6 });
});

async function run(sub: string, options: Record<string, unknown> = {}) {
  const interaction = makeChatInput(client, {
    commandName: 'settings',
    userId: '9',
    guildId,
    subcommandGroup: 'appeals',
    subcommand: sub,
    options,
    guild: world.guild,
  });
  client.emit(Events.InteractionCreate, interaction as never);
  await settle();
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  return JSON.stringify(interaction.editReply.mock.calls[0]);
}

const logs = () => JSON.stringify(send.mock.calls);

describe('/settings appeals set', () => {
  it('turns appeals on in a staff-only channel and logs it', async () => {
    const text = await run('set', { channel: appealsChannel('70') });
    expect(appealsChannelId(container.db, guildId)).toBe('70');
    expect(text).toContain('Ban appeals are on');
    expect(text).toContain('Appeal');
    expect(logs()).toContain('Appeals on');
    expect(await run('set', { channel: appealsChannel('70') })).toContain('already go to <#70>');
    expect(await run('set', { channel: appealsChannel('71') })).toContain(
      'Open appeals stay in <#70>',
    );
    expect(logs()).toContain('Previously <#70>');
  });

  it('refuses a channel everyone can read, or one the bot cannot post in', async () => {
    expect(await run('set', { channel: appealsChannel('70', { open: true }) })).toContain(
      'Everyone can read <#70>',
    );
    expect(await run('set', { channel: appealsChannel('71', { bot: false }) })).toContain(
      'View Channel and Send Messages and Read Message History',
    );
    expect(appealsChannelId(container.db, guildId)).toBeUndefined();
    expect(logs()).not.toContain('Appeals on');
  });

  it('refuses to move appeals to the active Verify panel channel', async () => {
    setAppealsChannel(container.db, guildId, '71', 1);
    setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'panel' }, 1);

    expect(await run('set', { channel: appealsChannel('70') })).toContain(
      "holds the join gate's Verify panel",
    );
    expect(appealsChannelId(container.db, guildId)).toBe('71');
    expect(logs()).not.toContain('Appeals on');
  });

  it('needs Manage Server', async () => {
    world.join('9', { permissions: PermissionFlagsBits.BanMembers });
    expect(await run('set', { channel: appealsChannel('70') })).toContain('Manage Server');
    expect(appealsChannelId(container.db, guildId)).toBeUndefined();
  });
});

describe('/settings appeals clear', () => {
  it('turns appeals off, says how many stay open and logs it', async () => {
    expect(await run('clear')).toContain('already off');
    setAppealsChannel(container.db, guildId, '70', 1);
    claimAppeal(container.db, {
      guildId,
      caseId: 1,
      userId: '5',
      channelId: '70',
      text: 'x',
      now: 1,
    });
    const text = await run('clear');
    expect(text).toContain('Ban appeals are off');
    expect(text).toContain('1 open appeal in <#70> can still be accepted or denied');
    expect(appealsChannelId(container.db, guildId)).toBeUndefined();
    expect(logs()).toContain('Appeals off');
  });
});
