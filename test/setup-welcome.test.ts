import { container } from '@sapphire/framework';
import {
  Collection,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { markGuildDeparted } from '../src/features/guilds/index.js';
import { botPermissionBits, inviteUrl, permissionAreas } from '../src/features/install/index.js';
import { welcomeControls, welcomeDelayMs, welcomeGuild } from '../src/features/setup/index.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

const appId = '1234';
const ownerId = '20';

interface WorldOptions {
  id?: string;
  /** The bot's server permissions once Discord has given it its role. */
  bits?: bigint;
  /** The bot's permissions in the system channel; null for a server without one. */
  channelBits?: bigint | null;
  /** Whether the bot is still in the server when the welcome runs. */
  present?: boolean;
  /** Who the audit log says added the bot; null when it cannot be read. */
  adder?: string | null;
}

function world({
  id = '10',
  bits = botPermissionBits,
  channelBits = PermissionsBitField.All,
  present = true,
  adder = '21',
}: WorldOptions = {}) {
  const member = (permissions: bigint) => ({
    id: 'me',
    roles: { highest: { position: 5 } },
    permissions: new PermissionsBitField(permissions),
  });
  // Discord gives a new bot its role just after the join: the cached member has no permissions.
  const fetched = member(bits);
  const send = vi.fn(async (_payload: unknown) => ({ id: '1' }));
  const dm = vi.fn(async (_userId: string, _payload: unknown) => ({ id: '2' }));
  const guild = {
    id,
    name: 'Test Server',
    ownerId,
    available: true,
    fetchAuditLogs: vi.fn(async (_options: unknown) => {
      if (adder === null) throw new Error('Missing Permissions');
      return {
        entries: new Collection([
          ['2', { targetId: 'other-bot', executorId: '99' }],
          ['1', { targetId: 'me', executorId: adder }],
        ]),
      };
    }),
    systemChannel:
      channelBits === null
        ? null
        : { id: '30', permissionsFor: vi.fn(() => new PermissionsBitField(channelBits)), send },
    roles: { cache: new Map() },
    members: {
      me: member(0n),
      fetchMe: vi.fn(async (_options: { force: boolean }) => fetched),
    },
    client: {
      application: { id: appId },
      guilds: { cache: new Map<string, unknown>() },
      users: { send: dm },
    },
  };
  if (present) guild.client.guilds.cache.set(id, guild);
  return { guild, send, dm };
}

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
});

afterEach(() => {
  vi.useRealTimers();
  closeDatabase(container.db);
});

describe('setup welcome', () => {
  it('posts in the system channel when it can, pinging only who added it, after reading its role', async () => {
    const w = world();
    expect(await welcomeGuild(w.guild as never)).toBe('channel');
    expect(w.guild.members.fetchMe).toHaveBeenCalledExactlyOnceWith({ force: true });
    expect(w.send).toHaveBeenCalledOnce();
    expect(w.dm).not.toHaveBeenCalled();
    const sent = w.send.mock.calls[0]?.[0];
    expect(sent).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [], users: ['21'] },
      files: [{ name: 'welcome.png' }],
    });
    const text = cardText(sent);
    expect(text).toMatch(/^<@21>\n## 👋 Hey, I'm Tincazz/);
    expect(text).toContain('Only members with **Manage Server**');
    expect(text).toContain('`/help`');
    // Nothing is missing, so nothing is said about permissions.
    expect(text).not.toContain('permissions');
    expect(text).not.toContain(inviteUrl(appId));
    expect(cardButtons(sent)).toEqual([welcomeControls.quick, welcomeControls.more]);
    expect(JSON.stringify(sent)).toContain(welcomeControls.use);
    expect(JSON.stringify(sent)).toContain('attachment://welcome.png');
  });

  it.each([
    ['the audit log cannot be read', { adder: null }],
    ['it lacks View Audit Log', { bits: botPermissionBits & ~PermissionFlagsBits.ViewAuditLog }],
  ])('pings nobody when %s', async (_case, options) => {
    const w = world(options);
    expect(await welcomeGuild(w.guild as never)).toBe('channel');
    const sent = w.send.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ allowedMentions: { parse: [], users: [] } });
    expect(cardText(sent)).not.toContain('<@');
  });

  it('leaves the banner out where it cannot attach files', async () => {
    const w = world({
      channelBits: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages,
    });
    expect(await welcomeGuild(w.guild as never)).toBe('channel');
    const sent = w.send.mock.calls[0]?.[0];
    expect(sent).not.toHaveProperty('files');
    expect(JSON.stringify(sent)).not.toContain('attachment://');
    expect(cardButtons(sent)).toHaveLength(2);
  });

  it('lists what missing permissions block, with the invite link that grants them', async () => {
    const w = world({ bits: botPermissionBits & ~PermissionFlagsBits.BanMembers });
    expect(await welcomeGuild(w.guild as never)).toBe('channel');
    const text = cardText(w.send.mock.calls[0]?.[0]);
    expect(text).toContain(`⚠️ **${permissionAreas.moderation}:** Ban Members`);
    expect(text).toContain(`⚠️ **${permissionAreas.protection}:** Ban Members`);
    expect(text).not.toContain(`**${permissionAreas.members}:**`);
    expect(text).toContain(inviteUrl(appId));
  });

  it.each([
    ['it cannot post in the system channel', PermissionFlagsBits.ViewChannel],
    ['the server has no system channel', null],
  ])('DMs the owner, naming the server, when %s', async (_case, channelBits) => {
    const w = world({ channelBits });
    expect(await welcomeGuild(w.guild as never)).toBe('owner');
    expect(w.send).not.toHaveBeenCalled();
    expect(w.dm).toHaveBeenCalledOnce();
    const [userId, sent] = w.dm.mock.calls[0] ?? [];
    expect(userId).toBe(ownerId);
    expect(sent).toMatchObject({ allowedMentions: { parse: [] } });
    const text = cardText(sent);
    expect(text).toContain('Tincazz was added to Test Server');
    expect(text).toContain('`/setup`');
    // Setup needs the server, so a DM has nothing to press.
    expect(cardButtons(sent)).toEqual([]);
    expect(JSON.stringify(sent)).not.toContain('wel:1:');
  });

  it('DMs the owner when the channel post fails, and logs when neither works', async () => {
    const w = world();
    w.send.mockRejectedValueOnce(new Error('Missing Access'));
    expect(await welcomeGuild(w.guild as never)).toBe('owner');
    expect(w.dm).toHaveBeenCalledOnce();

    const none = world({ channelBits: null });
    none.dm.mockRejectedValueOnce(new Error('Cannot send messages to this user'));
    expect(await welcomeGuild(none.guild as never)).toBe('failed');
    expect(container.logger.warn).toHaveBeenCalledTimes(2);
  });

  it('sends nothing when the bot left or the server went unavailable while waiting', async () => {
    const gone = world({ present: false });
    expect(await welcomeGuild(gone.guild as never)).toBe('gone');
    const unavailable = world();
    unavailable.guild.available = false;
    expect(await welcomeGuild(unavailable.guild as never)).toBe('gone');
    for (const w of [gone, unavailable]) {
      expect(w.guild.members.fetchMe).not.toHaveBeenCalled();
      expect(w.send).not.toHaveBeenCalled();
      expect(w.dm).not.toHaveBeenCalled();
    }
  });

  it('welcomes a server joined while running once, after the delay, but not one added back', async () => {
    vi.useFakeTimers();
    const fresh = world({ id: '10' });
    const back = world({ id: '11' });
    const available = world({ id: '12' });
    markGuildDeparted(container.db, back.guild.id, 1);
    client.emit(Events.GuildCreate, fresh.guild as never);
    client.emit(Events.GuildCreate, back.guild as never);
    client.emit(Events.GuildAvailable, available.guild as never);
    await vi.advanceTimersByTimeAsync(welcomeDelayMs - 1);
    expect(fresh.guild.members.fetchMe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(fresh.send).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(welcomeDelayMs);
    expect(fresh.send).toHaveBeenCalledOnce();
    for (const w of [back, available]) {
      expect(w.guild.members.fetchMe).not.toHaveBeenCalled();
      expect(w.send).not.toHaveBeenCalled();
      expect(w.dm).not.toHaveBeenCalled();
    }
  });
});
