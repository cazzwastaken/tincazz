import { EventEmitter, once } from 'node:events';
import { container } from '@sapphire/framework';
import {
  type ButtonInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  Constants,
  DiscordAPIError,
  MessageFlags,
  OverwriteType,
  PermissionFlagsBits as P,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { moderationCases, moderationChannelLocks } from '../src/db/schema.js';
import { beginQuarantine, endQuarantine, quarantinedText } from '../src/features/antinuke/store.js';
import { logMod } from '../src/features/logs/index.js';
import { modLogCard } from '../src/features/logs/mod-cards.js';
import type { ChannelAction } from '../src/features/moderation/channel-actions.js';
import {
  modChannelCommand,
  purgeAction,
  purgeButton,
  runChannelAction,
} from '../src/features/moderation/channel-command.js';
import type { ChannelCommandAction } from '../src/features/moderation/command-specs.js';
import { decodePurgeId } from '../src/features/moderation/custom-ids.js';
import { isOwnDelete } from '../src/features/moderation/own-deletes.js';
import { purgeConfirmTtlMs, skipPurgeMessage } from '../src/features/moderation/purge-requests.js';
import { moderationRequest } from '../src/features/moderation/rest.js';
import { testDatabase } from './support/db.js';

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
  db = testDatabase();
  vi.clearAllMocks();
  container.logger = logged as never;
  container.moderationPurges = undefined;
  container.moderationOwnDeletes = undefined;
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
  const post = vi.fn(
    async (route: string, request: { body: { messages: string[] }; reason: string }) => {
      if (route !== Routes.channelBulkDelete(id)) throw new Error(`Unexpected request: ${route}`);
      // Discord counts unknown IDs toward the limits and deletes the rest.
      for (const messageId of request.body.messages) messages.delete(messageId);
    },
  );
  const remove = vi.fn(async (route: string, _request: { reason: string }) => {
    if (route === permissionRoute) {
      overwrites.delete(guildId);
      return;
    }
    const messageId = route.split('/').at(-1);
    if (!messageId || !messages.delete(messageId)) throw unknownMessage();
  });
  const fetch = vi.fn(async (options: { limit: number } | { message: string }) => {
    if ('limit' in options) {
      return new Map(recent.slice(0, options.limit).map((entry) => [entry.id, entry]));
    }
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
    client: { rest: { put, post, delete: remove } },
    permissionsFor: (member: { id: string }) =>
      new PermissionsBitField(member.id === actorId ? permissions.actor : permissions.bot),
  };
  return {
    channel,
    permissions,
    overwrites,
    messages,
    put,
    post,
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
    id: guildId,
    available: true,
    fetch: vi.fn(async () => undefined),
    channels: { cache: channels, fetch: async (id: string) => channels.get(id) ?? null },
    members: {
      cache: new Map([
        [actorId, actor],
        [botId, bot],
      ]),
      me: bot,
      fetch: async () => actor,
      fetchMe: async () => bot,
    },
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
      editReply: async (body: string | { content: string; components?: unknown[] }) => {
        if (typeof body !== 'string') components = body.components ?? [];
        return typeof body === 'string' ? body : body.content;
      },
    };
    let components: unknown[] = [];
    const result = await modChannelCommand(
      input as unknown as ChatInputCommandInteraction,
      db,
      sub as ChannelCommandAction,
    );
    return { text: String(result), flags, components, id };
  }
  /** Presses a button on the purge prompt of command interaction `token`. */
  async function press(token: string, choice: 'confirm' | 'cancel', user = actorId) {
    let reply: { content: string; flags?: MessageFlags } | undefined;
    let shown: { content: string; components: unknown[] } | undefined;
    const button = {
      guildId,
      guild,
      user: { id: user },
      inCachedGuild: () => true,
      reply: async (body: { content: string; flags: MessageFlags }) => {
        reply = body;
      },
      update: async (body: { content: string; components: unknown[] }) => {
        shown = body;
      },
      deferUpdate: async () => undefined,
      editReply: async (body: { content: string; components: unknown[] }) => {
        shown = body;
      },
    };
    await purgeButton(button as unknown as ButtonInteraction, db, { choice, token });
    return { reply, shown, text: shown?.content ?? reply?.content ?? '' };
  }
  /** Runs a purge and confirms it, as the moderator would. */
  async function purge(options: Record<string, unknown>, id?: string) {
    const prompt = await run('purge', options, id);
    return { prompt, ...(await press(prompt.id, 'confirm')) };
  }
  return { origin, target, guild, permissions, run, press, purge };
}

describe('channel moderation authority', () => {
  it('uses fresh channel authority, including grants that are not server-wide', async () => {
    const h = setup();
    h.permissions.fresh = P.ViewChannel;
    await h.run('slowmode', { duration: '6' });
    expect(h.origin.channel.rateLimitPerUser).toBe(6);

    h.origin.permissions.actor &= ~P.ManageChannels;
    const reply = await h.run('slowmode', { duration: '12' });
    expect(reply).toMatchObject({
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

  it('refuses a member anti-nuke quarantined, including at purge confirm', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    const prompt = await h.run('purge', { count: 2 });
    beginQuarantine(db, { guildId, userId: actorId, roleIds: [], now: 1 });
    const pressed = await h.press(prompt.id, 'confirm');
    expect(pressed.text).toContain(quarantinedText('?'));
    expect(pressed.text).toContain('Nothing was deleted');
    expect(h.origin.post).not.toHaveBeenCalled();
    expect((await h.run('slowmode', { duration: '15' })).text).toBe(quarantinedText('?'));
    expect(h.origin.channel.rateLimitPerUser).toBe(0);
    expect(db.select().from(moderationCases).all()).toEqual([]);
    endQuarantine(db, guildId, actorId);
    await h.run('slowmode', { duration: '15' });
    expect(h.origin.channel.rateLimitPerUser).toBe(15);
  });

  it('refuses a channel change when anti-nuke quarantines the caller during authorization', async () => {
    const h = setup();
    h.guild.fetch.mockImplementationOnce(async () => {
      beginQuarantine(db, { guildId, userId: actorId, roleIds: [], now: 1 });
      return undefined;
    });

    expect((await h.run('slowmode', { duration: '15' })).text).toBe(quarantinedText('?'));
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

describe('channel moderation purge', () => {
  it.each([{ count: 0 }, { count: 101 }])(
    'does not prompt, delete or reserve a case for an out-of-bounds count',
    async (options) => {
      const h = setup();
      h.origin.show(message('31'));
      const reply = await h.run('purge', options);
      expect(reply.text).toMatch(/Choose a count/);
      expect(reply.flags).toBe(MessageFlags.Ephemeral);
      expect(h.origin.messages.has('31')).toBe(true);
      expect(db.select().from(moderationCases).all()).toEqual([]);
    },
  );

  it('asks first and deletes nothing until the moderator confirms', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    const prompt = await h.run('purge', { count: 2 });
    expect(prompt.flags).toBe(MessageFlags.Ephemeral);
    expect(prompt.text).toContain('Purge <#23>?');
    expect(prompt.text).toContain('newest 2 messages');
    const ids = JSON.stringify(prompt.components);
    expect(decodePurgeId(`mp:confirm:${prompt.id}`)).toEqual({
      choice: 'confirm',
      token: prompt.id,
    });
    expect(ids).toContain(`mp:confirm:${prompt.id}`);
    expect(ids).toContain(`mp:cancel:${prompt.id}`);
    expect(h.origin.post).not.toHaveBeenCalled();
    expect(db.select().from(moderationCases).all()).toEqual([]);

    const pressed = await h.press(prompt.id, 'confirm');
    expect(pressed.text).toContain(
      'Checked 2 messages, submitted 2 messages for deletion in <#23>.',
    );
    expect(pressed.shown?.components).toEqual([]);
    expect(h.origin.post).toHaveBeenCalledOnce();
    expect(db.select().from(moderationCases).all()).toMatchObject([
      { action: 'purge', status: 'applied', interactionId: prompt.id },
    ]);
  });

  it('leaves the messages of a prefix command out of the purge, so its prompt keeps its buttons', async () => {
    const h = setup();
    // 31 and 32 are older; 33 is the `?purge 2` line and 34 its prompt.
    h.origin.show(message('34'), message('33'), message('32'), message('31'));
    const prompt = await runChannelAction({
      db,
      guild: h.guild as never,
      originId: '23',
      targetId: '23',
      actorId,
      action: { type: 'purge', count: 2 },
      options: {
        getUser: () => null,
        getString: () => null,
        getInteger: () => null,
        getBoolean: () => null,
      },
      commandId: '33',
      skipIds: ['33'],
    });
    expect('prompt' in prompt).toBe(true);
    skipPurgeMessage('33', '34');
    const pressed = await h.press('33', 'confirm');
    expect(pressed.text).toContain('Checked 2 messages');
    expect([...h.origin.messages.keys()].sort()).toEqual(['33', '34']);
  });

  describe('until a message', () => {
    /** Real snowflake sizes, where a number would lose the last digits. */
    const at = (n: number) => String(100_000_000_000_000_000n + BigInt(n));

    it.each([
      ['an ID', at(2)],
      ['a link', `https://discord.com/channels/${'2'.repeat(18)}/${'3'.repeat(18)}/${at(2)}`],
    ])('names the message in the prompt from %s, and deletes nothing yet', async (_name, until) => {
      const h = setup();
      // Links need full-size IDs, so give this server and channel some.
      const channelId = '3'.repeat(18);
      h.guild.id = '2'.repeat(18);
      const target = makeChannel(channelId);
      h.guild.channels.cache.set(channelId, target.channel);
      target.show(message(at(4)), message(at(3)), message(at(2)), message(at(1)));
      const result = await runChannelAction({
        db,
        guild: h.guild as never,
        originId: channelId,
        targetId: channelId,
        actorId,
        action: purgeAction(h.guild.id, channelId, { until }) as ChannelAction,
        options: { getString: () => null } as never,
        commandId: '90',
      });
      expect(JSON.stringify(result)).toContain(
        `newer than https://discord.com/channels/${h.guild.id}/${channelId}/${at(2)}`,
      );
      expect(target.post).not.toHaveBeenCalled();
    });

    it('stops at the message, even one deleted before the moderator confirms', async () => {
      const h = setup();
      const shown = [4, 3, 2, 1].map((n) => message(at(n)));
      h.origin.show(...shown);
      const kept = await h.purge({ until: at(2) });
      expect(kept.text).toContain('Checked 2 messages, submitted 2 messages');
      expect(kept.text).not.toContain('most I check');
      expect(h.origin.post.mock.calls[0]?.[1].body.messages).toEqual([at(4), at(3)]);

      const prompt = await h.run('purge', { until: at(2) });
      h.origin.channel.messages.fetch.mockResolvedValueOnce(
        new Map([4, 3, 1].map((n) => [at(n), message(at(n))])),
      );
      await h.press(prompt.id, 'confirm');
      expect(h.origin.post.mock.calls[1]?.[1].body.messages).toEqual([at(4), at(3)]);
    });

    it('stops at 100 messages and says there may be more', async () => {
      const h = setup();
      h.origin.show(...Array.from({ length: 103 }, (_, i) => message(at(103 - i))));
      const { text } = await h.purge({ until: at(1) });
      expect(text).toContain('Checked 100 messages, submitted 100 messages');
      expect(text).toContain("That's the most I check at once");
      expect(h.origin.post.mock.calls[0]?.[1].body.messages.at(-1)).toBe(at(4));
    });

    it('does not prompt for a message that is not in the channel', async () => {
      const h = setup();
      h.origin.show(message(at(4)), message(at(3)));
      const { text, components } = await h.run('purge', { until: at(9) });
      expect(text).toContain("can't find that message in <#23>");
      expect(components).toEqual([]);
      expect(container.moderationPurges?.size ?? 0).toBe(0);
    });

    it.each([
      [{}, 'Choose a count'],
      [{ count: 5, until: at(1) }, 'not both'],
      [{ until: 'soon' }, 'Give a message link'],
      [{ until: `https://discord.com/channels/${at(7)}/${at(8)}/${at(1)}` }, 'another server'],
      [{ until: `${at(8)}-${at(1)}` }, `is in <#${at(8)}>`],
    ])('refuses %o without asking Discord', async (options, reason) => {
      const h = setup();
      expect((await h.run('purge', options)).text).toContain(reason);
      expect(h.origin.channel.messages.fetch).not.toHaveBeenCalled();
    });
  });

  it('lets only the invoking moderator confirm, and Cancel deletes nothing', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    const prompt = await h.run('purge', { count: 2 });
    const other = await h.press(prompt.id, 'confirm', '99');
    expect(other.reply).toEqual({
      content: expect.stringContaining('Only the moderator'),
      flags: MessageFlags.Ephemeral,
    });
    expect(await h.press(prompt.id, 'cancel', '99')).toMatchObject({
      reply: { content: expect.stringContaining('Only the moderator') },
    });
    expect((await h.press(prompt.id, 'cancel')).text).toContain('Purge cancelled');
    expect((await h.press(prompt.id, 'confirm')).text).toContain('expired or was already used');
    expect(h.origin.post).not.toHaveBeenCalled();
    expect(h.origin.messages.size).toBe(2);
    expect(db.select().from(moderationCases).all()).toEqual([]);
  });

  it('expires the prompt', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    const prompt = await h.run('purge', { count: 2 });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + purgeConfirmTtlMs + 1);
      expect((await h.press(prompt.id, 'confirm')).text).toContain('expired');
    } finally {
      vi.useRealTimers();
    }
    expect(h.origin.post).not.toHaveBeenCalled();
  });

  it('checks permissions again at confirm time', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    const prompt = await h.run('purge', { count: 2 });
    h.origin.permissions.actor &= ~P.ManageMessages;
    const pressed = await h.press(prompt.id, 'confirm');
    expect(pressed.text).toContain(
      'You need View Channel, Read Message History and Manage Messages',
    );
    expect(pressed.text).toContain('Nothing was deleted');
    expect(h.origin.post).not.toHaveBeenCalled();
    expect(db.select().from(moderationCases).all()).toEqual([]);

    h.origin.permissions.actor = allStaff;
    h.origin.permissions.bot &= ~P.ReadMessageHistory;
    expect((await h.run('purge', { count: 2 })).text).toContain('I need View Channel');
  });

  it.each([
    ['quarantine', quarantinedText('?')],
    ['permission loss', 'You need View Channel, Read Message History and Manage Messages'],
  ] as const)('refuses purge after %s during the candidate scan', async (change, reason) => {
    const h = setup();
    const a = message('31');
    const b = message('32');
    h.origin.show(a, b);
    const prompt = await h.run('purge', { count: 2 });
    h.origin.channel.messages.fetch.mockImplementationOnce(async () => {
      if (change === 'quarantine') {
        beginQuarantine(db, { guildId, userId: actorId, roleIds: [], now: 1 });
      } else {
        h.origin.permissions.actor &= ~P.ManageMessages;
      }
      return new Map([
        [a.id, a],
        [b.id, b],
      ]);
    });

    const pressed = await h.press(prompt.id, 'confirm');
    expect(pressed.text).toContain(reason);
    expect(pressed.text).toContain('Nothing was deleted.');
    expect(h.origin.messages.size).toBe(2);
    expect(db.select().from(moderationCases).all()).toEqual([]);
  });

  it('cancels a reserved purge if quarantine starts before REST dispatch', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    const transport = vi.fn(async () => new Response(null, { status: 204 }));
    const rest = new REST({ makeRequest: moderationRequest(transport) }).setToken('test');
    h.origin.post.mockImplementationOnce(async (_route, request) => {
      await Promise.resolve();
      beginQuarantine(db, { guildId, userId: actorId, roleIds: [], now: 1 });
      await rest.post(Routes.channelBulkDelete('23'), request);
    });

    const { text } = await h.purge({ count: 2 });
    expect(text).toContain(quarantinedText('?'));
    expect(transport).not.toHaveBeenCalled();
    expect(isOwnDelete('23', '31')).toBe(false);
    expect(db.select().from(moderationCases).all()).toMatchObject([{ status: 'failed' }]);
  });

  it('deletes in one bulk request carrying the case reason, skipping old, pinned and other authors', async () => {
    const h = setup();
    h.origin.show(
      message('31', { pinned: true }),
      message('32', { age: Constants.MaxBulkDeletableMessageAge - 1000 }),
      message('33', { author: '70' }),
      message('34'),
      message('35'),
      message('36'),
    );
    const { prompt, text } = await h.purge({ count: 5, author: { id: authorId }, reason: 'Spam' });
    expect(prompt.text).toContain('from <@25>');
    expect(text).toContain('Checked 5 messages, submitted 2 messages for deletion in <#23>.');
    expect(h.origin.post).toHaveBeenCalledExactlyOnceWith(Routes.channelBulkDelete('23'), {
      body: { messages: ['34', '35'] },
      reason: expect.stringMatching(/^Tincazz case #1 \(21\): Spam$/),
    });
    expect(h.origin.remove).not.toHaveBeenCalled();
    expect(h.origin.messages.has('36')).toBe(true);
    // The message logs skip what the purge removed.
    expect(isOwnDelete('23', '34')).toBe(true);
    expect(isOwnDelete('23', '33')).toBe(false);
    expect(logMod).toHaveBeenCalledWith(
      guildId,
      expect.objectContaining({
        type: 'case',
        detail: { kind: 'purge', checked: 5, counted: 'submitted', count: 2, authorId },
      }),
      expect.any(Number),
    );
  });

  it('reports submitted IDs, not deletions, if someone else deletes one before the bulk request', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    h.origin.post.mockImplementationOnce(async (_route, { body }) => {
      h.origin.messages.delete('31');
      for (const id of body.messages) h.origin.messages.delete(id);
    });

    const { text } = await h.purge({ count: 2 });
    expect(text).toContain('submitted 2 messages for deletion');
    expect(text).not.toContain('deleted 2');
    expect(cardText()).toContain('**Submitted for deletion:** 2 messages');
    expect(cardText()).not.toContain('**Deleted:**');
  });

  it('uses the single-message route for one message, and reports none eligible without a case', async () => {
    const h = setup();
    h.origin.show(message('31', { pinned: true }), message('32'));
    expect((await h.purge({ count: 2 })).text).toContain('Checked 2 messages, deleted 1');
    expect(h.origin.remove).toHaveBeenCalledExactlyOnceWith(Routes.channelMessage('23', '32'), {
      reason: expect.stringContaining('Tincazz case #1'),
    });
    expect(h.origin.post).not.toHaveBeenCalled();
    expect((await h.purge({ count: 1 })).text).toContain(
      'Checked 1 message, deleted 0: none were eligible',
    );
    expect(db.select().from(moderationCases).all()).toHaveLength(1);
  });

  it('counts a single message someone else already deleted as nothing to delete, not a refusal', async () => {
    const h = setup();
    h.origin.show(message('31'));
    h.origin.remove.mockRejectedValueOnce(unknownMessage());
    expect((await h.purge({ count: 1 })).text).toContain('Checked 1 message, deleted 0 in <#23>.');
    expect(isOwnDelete('23', '31')).toBe(false);
    expect(db.select().from(moderationCases).all()).toMatchObject([{ status: 'applied' }]);
  });

  it('records a refused delete as failed and forgets its own-delete marks', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'));
    const code = RESTJSONErrorCodes.MissingPermissions;
    h.origin.post.mockRejectedValueOnce(
      new DiscordAPIError({ code, message: 'Missing' }, code, 403, 'POST', '/', {
        body: undefined,
        files: undefined,
      }),
    );
    expect((await h.purge({ count: 2 })).text).toContain('deleted 0 in <#23>. Discord refused');
    expect(isOwnDelete('23', '31')).toBe(false);
    expect(db.select().from(moderationCases).all()).toMatchObject([{ status: 'failed' }]);
  });

  it('records an unconfirmed delete and never replays it, even on a second Confirm', async () => {
    const h = setup();
    h.origin.show(message('31'), message('32'), message('33'));
    h.origin.post.mockRejectedValueOnce(new Error('connection interrupted'));
    const first = await h.purge({ count: 3 });
    expect(first.text).toContain("couldn't confirm the delete of 3 messages");
    // A repeated press finds the case keyed on the command's interaction, not a new prompt.
    expect((await h.press(first.prompt.id, 'confirm')).text).toContain('case #1 (unconfirmed)');
    expect(h.origin.post).toHaveBeenCalledOnce();
    expect(isOwnDelete('23', '31')).toBe(true);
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
    const first = h.purge({ count: 1 });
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

  it('keeps the busy channels on the container, shared by every copy of the module', async () => {
    const h = setup();
    // A set another copy of the module put there is the one this copy reads.
    container.moderationBusyChannels = new Set(['23']);
    try {
      expect((await h.run('slowmode', { duration: '5' })).text).toContain('in progress');
    } finally {
      container.moderationBusyChannels = undefined;
    }
    expect(h.origin.channel.rateLimitPerUser).toBe(0);
  });
});

describe('channel moderation slowmode', () => {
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

describe('channel moderation lock and unlock', () => {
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
    expect(reply.text).toContain(
      'Not locked out: 1 role and 1 member, because this channel’s permissions allow them to send messages or use threads. Remove those allows to lock them out too.',
    );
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

describe('channel moderation local storage failures', () => {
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
