import { EventEmitter, once } from 'node:events';
import { container } from '@sapphire/framework';
import {
  ChannelType,
  type ChatInputCommandInteraction,
  Constants,
  DiscordAPIError,
  MessageFlags,
  OverwriteType,
  PermissionFlagsBits as P,
  PermissionsBitField,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db, openDatabase } from '../src/db/index.js';
import { moderationCases, moderationChannelLocks } from '../src/db/schema.js';
import { modLogCard } from '../src/features/logs/cards.js';
import { logMod } from '../src/features/logs/index.js';
import { modChannelCommand } from '../src/features/moderation/channel-command.js';

vi.mock('../src/features/logs/index.js', () => ({ logMod: vi.fn(async () => undefined) }));

const guildId = '20';
const actorId = '21';
const botId = '22';
const authorId = '25';
const allStaff =
  P.ViewChannel | P.ReadMessageHistory | P.ManageMessages | P.ManageChannels | P.ManageRoles;
const lockBits =
  P.SendMessages | P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads;

let db: Db;
const logged = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
const cardText = () =>
  JSON.stringify(vi.mocked(logMod).mock.calls.map(([, event]) => modLogCard(event, 0)));
beforeEach(() => {
  db = openDatabase(':memory:');
  vi.clearAllMocks();
  container.logger = logged as never;
});
afterEach(() => closeDatabase(db));

interface TestMessage {
  id: string;
  author: { id: string };
  pinned: boolean;
  createdTimestamp: number;
  deletable: boolean;
}

function message(id: string, { author = authorId, pinned = false, age = 0 } = {}): TestMessage {
  return {
    id,
    author: { id: author },
    pinned,
    createdTimestamp: Date.now() - age,
    deletable: true,
  };
}

function unknownMessage() {
  const code = RESTJSONErrorCodes.UnknownMessage;
  return new DiscordAPIError({ code, message: 'Unknown Message' }, code, 404, 'GET', '/', {
    body: undefined,
    files: undefined,
  });
}

interface TestOverwrite {
  id: string;
  type: OverwriteType;
  allow: PermissionsBitField;
  deny: PermissionsBitField;
}

function overwrite(id: string, type: OverwriteType, allow = 0n, deny = 0n): TestOverwrite {
  return { id, type, allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny) };
}

function makeChannel(id: string) {
  const recent: TestMessage[] = [];
  const messages = new Map<string, TestMessage>();
  const overwrites = new Map<string, TestOverwrite>();
  const permissionRoute = Routes.channelPermission(id, guildId);
  const permissions = { actor: allStaff, bot: allStaff };
  let slowmode = 0;
  const put = vi.fn(async (route: string, request: { body: { allow: string; deny: string } }) => {
    if (route !== permissionRoute) throw new Error(`Unexpected request: ${route}`);
    const { allow, deny } = request.body;
    overwrites.set(guildId, overwrite(guildId, OverwriteType.Role, BigInt(allow), BigInt(deny)));
  });
  const remove = vi.fn(async (route: string, _request: { reason: string }) => {
    if (route === permissionRoute) {
      overwrites.delete(guildId);
      return;
    }
    const messageId = route.split('/').at(-1);
    if (!messageId || !messages.delete(messageId)) throw unknownMessage();
  });
  const fetch = vi.fn(async (options: { limit: number } | { message: string }) => {
    if ('limit' in options) return new Map(recent.map((entry) => [entry.id, entry]));
    const entry = messages.get(options.message);
    if (!entry) throw unknownMessage();
    return entry;
  });
  const setRateLimitPerUser = vi.fn(async (seconds: number, _reason: string) => {
    slowmode = seconds;
  });
  const channel = {
    id,
    guildId,
    type: ChannelType.GuildText as ChannelType,
    parentId: null as string | null,
    get rateLimitPerUser() {
      return slowmode;
    },
    setRateLimitPerUser,
    messages: { fetch },
    permissionOverwrites: { cache: overwrites },
    client: { rest: { put, delete: remove } },
    permissionsFor: (member: { id: string }) =>
      new PermissionsBitField(member.id === actorId ? permissions.actor : permissions.bot),
  };
  return {
    channel,
    permissions,
    overwrites,
    messages,
    put,
    remove,
    setRateLimitPerUser,
    show(...entries: TestMessage[]) {
      recent.push(...entries);
      for (const entry of entries) messages.set(entry.id, entry);
    },
  };
}

function setup() {
  const origin = makeChannel('23');
  const target = makeChannel('24');
  const channels = new Map([
    [origin.channel.id, origin.channel],
    [target.channel.id, target.channel],
  ]);
  const permissions = { fresh: allStaff, timedOut: false };
  const actor = {
    id: actorId,
    get permissions() {
      return new PermissionsBitField(permissions.fresh);
    },
    isCommunicationDisabled: () => permissions.timedOut,
  };
  const bot = { id: botId, isCommunicationDisabled: () => false };
  const guild = {
    fetch: async () => undefined,
    channels: { fetch: async (id: string) => channels.get(id) ?? null },
    members: { fetch: async () => actor, fetchMe: async () => bot },
  };
  let nextId = 0;
  async function run(sub: string, options: Record<string, unknown> = {}, id = `${++nextId}`) {
    let flags: MessageFlags | undefined;
    const input = {
      id,
      guild,
      guildId,
      channel: origin.channel,
      channelId: origin.channel.id,
      user: { id: actorId },
      memberPermissions: new PermissionsBitField(allStaff),
      inCachedGuild: () => true,
      options: {
        getSubcommand: () => sub,
        getChannel: (name: string) => options[name],
        getUser: (name: string) => options[name],
        getInteger: (name: string) => options[name],
        getBoolean: (name: string) => options[name],
        getString: (name: string) => options[name],
      },
      deferReply: async (reply: { flags: MessageFlags }) => {
        flags = reply.flags;
      },
      reply: async (reply: { content: string; flags: MessageFlags }) => {
        flags = reply.flags;
        return reply.content;
      },
      editReply: async (content: string) => content,
    };
    const result = await modChannelCommand(input as unknown as ChatInputCommandInteraction, db);
    return { text: String(result), flags };
  }
  return { origin, target, permissions, run };
}

describe('/mod-channel authority', () => {
  it('uses fresh channel authority, including grants that are not server-wide', async () => {
    const h = setup();
    h.permissions.fresh = P.ViewChannel;
    await h.run('slowmode', { duration: '6' });
    expect(h.origin.channel.rateLimitPerUser).toBe(6);

    h.origin.permissions.actor &= ~P.ManageChannels;
    const reply = await h.run('slowmode', { duration: '12' });
    expect(reply).toEqual({
      text: expect.stringContaining('You need View Channel and Manage Channels'),
      flags: MessageFlags.Ephemeral,
    });
    expect(h.origin.channel.rateLimitPerUser).toBe(6);
    expect(db.select().from(moderationCases).all()).toMatchObject([{ status: 'applied' }]);
  });

  it('checks the effective origin, destination and bot permissions separately', async () => {
    const h = setup();
    const options = { channel: h.target.channel, duration: '16' };
    h.origin.permissions.actor &= ~P.ManageChannels;
    expect((await h.run('slowmode', options)).text).toContain('where you run the command');
    h.origin.permissions.actor = allStaff;
    h.target.permissions.actor &= ~P.ViewChannel;
    expect((await h.run('slowmode', options)).text).toContain('You need View Channel');
    h.target.permissions.actor = allStaff;
    h.target.permissions.bot &= ~P.ManageChannels;
    expect((await h.run('slowmode', options)).text).toContain(
      'I need View Channel and Manage Channels',
    );
    expect(h.target.channel.rateLimitPerUser).toBe(0);
    expect(db.select().from(moderationCases).all()).toEqual([]);
  });

  it('refuses a timed-out member even if their role still has the required permission', async () => {
    const h = setup();
    h.permissions.timedOut = true;
    expect((await h.run('slowmode', { duration: '15' })).text).toContain('while timed out');
    expect(h.origin.channel.rateLimitPerUser).toBe(0);
    expect(db.select().from(moderationCases).all()).toEqual([]);
  });

  it.each([ChannelType.DM, ChannelType.PublicThread, ChannelType.GuildForum])(
    'does not moderate unsupported channel type %s as destination or origin',
    async (type) => {
      const h = setup();
      h.target.channel.type = type;
      expect((await h.run('lock', { channel: h.target.channel })).text).toContain('Pick a text');
      h.origin.channel.type = type;
      expect((await h.run('lock')).text).toContain('Run this command in a server text');
      expect(h.target.overwrites.has(guildId)).toBe(false);
      expect(h.origin.overwrites.has(guildId)).toBe(false);
    },
  );
});

describe('/mod-channel purge', () => {
  it.each([
    { count: 1, confirm: false },
    { count: 0, confirm: true },
    { count: 101, confirm: true },
  ])(
    'does not delete or reserve a case for an unconfirmed or out-of-bounds purge',
    async (options) => {
      const h = setup();
      h.origin.show(message('31'));
      const reply = await h.run('purge', options);
      expect(reply.text).toMatch(/Set confirm to True|Choose a count/);
      expect(reply.flags).toBe(MessageFlags.Ephemeral);
      expect(h.origin.messages.has('31')).toBe(true);
      expect(db.select().from(moderationCases).all()).toEqual([]);
    },
  );

  it('counts only confirmed deletes among the requested newest messages, omitting old, pinned, gone and other authors', async () => {
    const h = setup();
    const newlyPinned = message('34');
    h.origin.show(
      message('31', { pinned: true }),
      message('32', { age: Constants.MaxBulkDeletableMessageAge }),
      message('33', { author: '70' }),
      newlyPinned,
      message('35'),
      message('36'),
      message('37'),
      message('38'),
    );
    h.origin.messages.set(newlyPinned.id, { ...newlyPinned, pinned: true });
    h.origin.messages.delete('35');
    h.origin.remove.mockImplementationOnce(async () => {
      // The message disappeared between the fresh read and our DELETE.
      h.origin.messages.delete('36');
      throw unknownMessage();
    });

    const reply = await h.run('purge', { count: 7, confirm: true, author: { id: authorId } });
    expect(reply.text).toContain('Deleted 1 message in');
    expect(h.origin.remove.mock.calls.map(([route]) => route)).toEqual([
      Routes.channelMessage(h.origin.channel.id, '36'),
      Routes.channelMessage(h.origin.channel.id, '37'),
    ]);
    expect(h.origin.messages.has('37')).toBe(false);
    expect(h.origin.messages.has('38')).toBe(true);
    expect(logMod).toHaveBeenCalledWith(
      guildId,
      expect.objectContaining({
        type: 'case',
        detail: { kind: 'purge', deleted: 1, authorId, stopped: undefined },
      }),
      expect.any(Number),
    );
  });

  it('stops on an uncertain deletion, records the uncertainty and does not replay it', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'), message('33'));
    h.origin.remove
      .mockImplementationOnce(async () => {
        h.origin.messages.delete('31');
      })
      .mockRejectedValueOnce(new Error('connection interrupted'));
    const options = { count: 3, confirm: true };
    const first = await h.run('purge', options, '31');
    expect(first.text).toContain('Confirmed deletion of 1 message');
    expect(first.text).toContain('last delete could not be confirmed');
    expect((await h.run('purge', options, '31')).text).toContain('case #1 (unknown)');
    expect(h.origin.messages.has('33')).toBe(true);
    expect(h.origin.remove).toHaveBeenCalledTimes(2);
    expect(db.select().from(moderationCases).all()).toMatchObject([
      { action: 'purge', status: 'unknown' },
    ]);
  });

  it('treats a Discord request timeout as unconfirmed, like the member path', async () => {
    const h = setup();
    const code = 0 as RESTJSONErrorCodes;
    const timedOut = new DiscordAPIError(
      { code, message: 'Request Timeout' },
      code,
      408,
      'PATCH',
      '/',
      {
        body: undefined,
        files: undefined,
      },
    );
    h.origin.setRateLimitPerUser.mockRejectedValueOnce(timedOut);
    expect((await h.run('slowmode', { duration: '5' })).text).toContain(
      "couldn't confirm the slowmode change",
    );
    expect(db.select().from(moderationCases).all()).toMatchObject([
      { action: 'slowmode', status: 'unknown' },
    ]);
  });

  it('blocks an overlapping action on the same channel without blocking other channels', async () => {
    const h = setup();
    h.origin.show(message('31'));
    const gate = new EventEmitter();
    const deleting = once(gate, 'deleting');
    const paused = once(gate, 'resume');
    h.origin.remove.mockImplementationOnce(async () => {
      gate.emit('deleting');
      await paused;
      h.origin.messages.delete('31');
    });
    const first = h.run('purge', { count: 1, confirm: true });
    try {
      await Promise.race([deleting, first]);
      expect(h.origin.remove).toHaveBeenCalledOnce();
      expect((await h.run('slowmode', { duration: '5' })).text).toContain('in progress');
      await h.run('slowmode', { duration: '7', channel: h.target.channel });
      expect(h.target.channel.rateLimitPerUser).toBe(7);
      expect(h.origin.channel.rateLimitPerUser).toBe(0);
    } finally {
      gate.emit('resume');
      await first;
    }
    await h.run('slowmode', { duration: '5' });
    expect(h.origin.channel.rateLimitPerUser).toBe(5);
  });
});

describe('/mod-channel slowmode', () => {
  it('accepts a duration, off and bare seconds, and replies in words', async () => {
    const h = setup();
    expect((await h.run('slowmode', { duration: '5m' })).text).toContain(
      'Set slowmode to 5 minutes',
    );
    expect(h.origin.channel.rateLimitPerUser).toBe(300);
    expect((await h.run('slowmode', { duration: '5m' })).text).toContain(
      'Slowmode is already 5 minutes',
    );
    expect((await h.run('slowmode', { duration: '1h30m' })).text).toContain('Choose slowmode');
    expect((await h.run('slowmode', { duration: 'off' })).text).toContain('Turned off slowmode');
    expect(h.origin.channel.rateLimitPerUser).toBe(0);
  });

  it('sets the maximum slowmode and turns it off, recording both changes', async () => {
    const h = setup();
    expect((await h.run('slowmode', { duration: '21601' })).text).toContain('Choose slowmode');
    await h.run('slowmode', { duration: '21600', reason: 'Chat is too fast' });
    expect(h.origin.channel.rateLimitPerUser).toBe(21_600);
    expect((await h.run('slowmode', { duration: '0' })).text).toContain('Turned off slowmode');
    expect(h.origin.channel.rateLimitPerUser).toBe(0);
    expect(db.select().from(moderationCases).orderBy(moderationCases.id).all()).toMatchObject([
      {
        actorId,
        targetId: h.origin.channel.id,
        action: 'slowmode',
        status: 'applied',
        reason: 'Chat is too fast',
      },
      { action: 'slowmode', status: 'applied' },
    ]);
    expect(h.origin.setRateLimitPerUser).toHaveBeenCalledWith(
      21_600,
      expect.stringContaining('case #1'),
    );
  });

  it('does not attempt slowmode in an announcement channel', async () => {
    const h = setup();
    h.target.channel.type = ChannelType.GuildAnnouncement;
    const reply = await h.run('slowmode', { duration: '15', channel: h.target.channel });
    expect(reply.text).toContain('only available in text channels');
    expect(h.target.channel.rateLimitPerUser).toBe(0);
    expect(db.select().from(moderationCases).all()).toEqual([]);
  });
});

describe('/mod-channel lock and unlock', () => {
  it('restores mixed tri-states without touching updated unrelated permissions or bypass overwrites', async () => {
    const h = setup();
    const { channel, overwrites } = h.target;
    channel.type = ChannelType.GuildAnnouncement;
    channel.parentId = '60';
    const startingAllow = P.ViewChannel | P.SendMessages | P.CreatePrivateThreads;
    overwrites.set(
      guildId,
      overwrite(guildId, OverwriteType.Role, startingAllow, P.SendMessagesInThreads),
    );
    overwrites.set('51', overwrite('51', OverwriteType.Role, P.SendMessages));
    overwrites.set('52', overwrite('52', OverwriteType.Member, P.SendMessagesInThreads));

    const reply = await h.run('lock', { channel });
    expect(reply.text).toContain('1 role and 1 member can still post through their own allow');
    expect(reply.text).toContain('may no longer sync with its category');
    expect(overwrites.get(guildId)?.allow.bitfield).toBe(P.ViewChannel);
    expect(overwrites.get(guildId)?.deny.bitfield).toBe(lockBits);
    expect(db.select().from(moderationChannelLocks).all()).toMatchObject([
      {
        guildId,
        channelId: channel.id,
        overwriteExisted: true,
        sendMessages: true,
        sendMessagesInThreads: false,
        createPublicThreads: null,
        createPrivateThreads: true,
      },
    ]);
    overwrites.set(
      guildId,
      overwrite(guildId, OverwriteType.Role, P.AddReactions, lockBits | P.EmbedLinks),
    );
    const unlocked = await h.run('unlock', { channel });
    expect(unlocked.text).toContain('Unlocked <#');
    expect(unlocked.text).toContain('Check that it syncs with its category again');
    expect(overwrites.get(guildId)?.allow.bitfield).toBe(
      P.AddReactions | P.SendMessages | P.CreatePrivateThreads,
    );
    expect(overwrites.get(guildId)?.deny.bitfield).toBe(P.EmbedLinks | P.SendMessagesInThreads);
    expect(overwrites.get('51')?.allow.bitfield).toBe(P.SendMessages);
    expect(overwrites.get('52')?.allow.bitfield).toBe(P.SendMessagesInThreads);
    expect(db.select().from(moderationChannelLocks).all()).toEqual([]);
  });

  it.each([false, true])(
    'restores absence or a pre-existing empty overwrite: %s',
    async (existed) => {
      const h = setup();
      if (existed) h.origin.overwrites.set(guildId, overwrite(guildId, OverwriteType.Role));
      await h.run('lock');
      expect(h.origin.overwrites.get(guildId)?.deny.bitfield).toBe(lockBits);
      await h.run('unlock');
      expect(h.origin.overwrites.has(guildId)).toBe(existed);
      if (existed) expect(h.origin.overwrites.get(guildId)?.deny.bitfield).toBe(0n);
    },
  );

  it('keeps unrelated bits added to an overwrite the lock created', async () => {
    const h = setup();
    await h.run('lock');
    h.origin.overwrites.set(
      guildId,
      overwrite(guildId, OverwriteType.Role, P.AddReactions, lockBits),
    );
    await h.run('unlock');
    expect(h.origin.overwrites.get(guildId)?.allow.bitfield).toBe(P.AddReactions);
    expect(h.origin.overwrites.get(guildId)?.deny.bitfield).toBe(0n);
  });

  it('refuses to overwrite a staff edit to a tracked bit and keeps the saved state', async () => {
    const h = setup();
    await h.run('lock');
    h.origin.overwrites.set(
      guildId,
      overwrite(guildId, OverwriteType.Role, P.SendMessages, lockBits & ~P.SendMessages),
    );
    const reply = await h.run('unlock');
    expect(reply.text).toContain("I didn't overwrite them");
    expect(reply.text).toContain('Send Messages: Inherit');
    expect(h.origin.overwrites.get(guildId)?.allow.bitfield).toBe(P.SendMessages);
    expect(h.origin.overwrites.get(guildId)?.deny.bitfield).toBe(lockBits & ~P.SendMessages);
    expect(db.select().from(moderationChannelLocks).all()).toMatchObject([{ sendMessages: null }]);
  });

  it('discards only a newly saved snapshot on a definite Discord rejection', async () => {
    const h = setup();
    const code = RESTJSONErrorCodes.MissingPermissions;
    const refused = new DiscordAPIError(
      { code, message: 'Missing Permissions' },
      code,
      403,
      'PUT',
      '/',
      { body: undefined, files: undefined },
    );
    h.origin.put.mockRejectedValueOnce(refused);
    const failure = await h.run('lock');
    expect(failure.text).toContain('Discord rejected the channel lock');
    expect(failure.text).toContain(
      'sending and thread permissions at the server or category level',
    );
    expect(db.select().from(moderationChannelLocks).all()).toEqual([]);

    h.origin.put.mockRejectedValueOnce(new Error('reply lost'));
    await h.run('lock');
    const snapshot = db.select().from(moderationChannelLocks).all();
    expect(snapshot).toMatchObject([{ overwriteExisted: false }]);
    h.origin.put.mockRejectedValueOnce(refused);
    await h.run('lock');
    expect(db.select().from(moderationChannelLocks).all()).toEqual(snapshot);
  });

  it('recovers an ambiguous lock and clears an already-restored snapshot without replaying a write', async () => {
    const h = setup();
    h.origin.put.mockImplementationOnce(async () => {
      h.origin.overwrites.set(guildId, overwrite(guildId, OverwriteType.Role, 0n, lockBits));
      throw new Error('reply lost');
    });
    expect((await h.run('lock')).text).toContain("couldn't confirm the channel lock");
    expect(db.select().from(moderationChannelLocks).all()).toMatchObject([
      { overwriteExisted: false },
    ]);

    h.origin.remove.mockImplementationOnce(async () => {
      h.origin.overwrites.delete(guildId);
      throw new Error('reply lost');
    });
    expect((await h.run('unlock')).text).toContain("couldn't confirm the channel unlock");
    expect((await h.run('unlock')).text).toContain('Cleared the saved lock');
    expect(h.origin.remove).toHaveBeenCalledTimes(1);
    expect(db.select().from(moderationChannelLocks).all()).toEqual([]);
    expect(db.select().from(moderationCases).all()).toMatchObject([
      { action: 'lock', status: 'unknown' },
      { action: 'unlock', status: 'unknown' },
      { action: 'unlock', status: 'applied' },
    ]);
  });
});

describe('/mod-channel local storage failures', () => {
  const reason = 'confidential channel reason';
  const fail = (table: string, when: 'INSERT' | 'UPDATE') =>
    db.$client.exec(`
      CREATE TRIGGER fail_${table}_${when.toLowerCase()} BEFORE ${when} ON ${table}
      BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END;
    `);
  const loggedText = () => JSON.stringify(logged.error.mock.calls.map((call) => call.map(String)));

  it('does not touch Discord or log the reason when the case cannot be reserved', async () => {
    const h = setup();
    fail('moderation_cases', 'INSERT');
    const reply = await h.run('slowmode', { duration: '5', reason });
    expect(reply.text).toContain("couldn't record the case");
    expect(h.origin.setRateLimitPerUser).not.toHaveBeenCalled();
    expect(logged.error).toHaveBeenCalled();
    expect(loggedText()).not.toContain(reason);
  });

  it('does not lock or keep a case when the lock snapshot cannot be saved', async () => {
    const h = setup();
    fail('moderation_channel_locks', 'INSERT');
    const reply = await h.run('lock', { reason });
    expect(reply.text).toContain("couldn't record the case");
    expect(h.origin.put).not.toHaveBeenCalled();
    expect(db.select().from(moderationCases).all()).toEqual([]);
    expect(loggedText()).not.toContain(reason);
  });

  it('reports an unsaved outcome without logging the reason', async () => {
    const h = setup();
    fail('moderation_cases', 'UPDATE');
    const reply = await h.run('slowmode', { duration: '5', reason });
    expect(h.origin.channel.rateLimitPerUser).toBe(5);
    expect(reply.text).toContain("couldn't save the result of case #1");
    expect(reply.text).toContain('audit log');
    expect(db.select().from(moderationCases).all()).toMatchObject([{ status: 'pending' }]);
    expect(logged.error).toHaveBeenCalled();
    expect(loggedText()).not.toContain(reason);
    expect(logMod).toHaveBeenCalledOnce();
    const card = cardText();
    expect(card).toContain('Case #1 · Slowmode');
    expect(card).toContain('Discord applied it');
    expect(card).toContain('Not saved');
    // The mod log is for staff and carries the reason; the bot's own logger never does.
    expect(card).toContain(reason);
  });

  it('still logs a refused change whose outcome could not be saved', async () => {
    const h = setup();
    fail('moderation_cases', 'UPDATE');
    const code = RESTJSONErrorCodes.MissingPermissions;
    h.origin.setRateLimitPerUser.mockRejectedValueOnce(
      new DiscordAPIError({ code, message: 'Missing Permissions' }, code, 403, 'PATCH', '/', {
        body: undefined,
        files: undefined,
      }),
    );
    expect((await h.run('slowmode', { duration: '5' })).text).toContain("couldn't save the result");
    const card = cardText();
    expect(card).toContain('Discord refused it');
    expect(card).toContain('Not saved');
  });
});
