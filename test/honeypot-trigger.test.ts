import { container } from '@sapphire/framework';
import {
  ApplicationIntegrationType,
  AuthorizingIntegrationOwners,
  DiscordAPIError,
  Events,
  type MessageCreateOptions,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  alreadyBanned,
  banRequestFailed,
  banUnchecked,
  handleHoneypotMessage,
  honeypot,
  honeypotConfig,
  memberUnchecked,
  resetCardSync,
  resetDmBudget,
  resetGuard,
  setHoneypot,
  type TriggerDeps,
  userInstalledOnly,
} from '../src/features/honeypot/index.js';
import type { ModEvent } from '../src/features/logs/index.js';
import { lockMember, unlockMember } from '../src/features/moderation/member-locks.js';
import { isOwnBanPurge, isOwnDelete } from '../src/features/moderation/own-deletes.js';
import { testEnv } from './support/env.js';

const plain = {
  joinedTimestamp: 2_000_000,
  permissions: new PermissionsBitField(0n),
  roles: { highest: { position: 1 } },
};

const author = { id: '5', bot: false, createdTimestamp: 1_000_000 };

interface MessageOverrides {
  author?: typeof author;
  member?: typeof plain | null;
  guildOwner?: string;
  me?: typeof plain | null;
  guildId?: string | null;
  guild?: null;
  channelId?: string;
  webhookId?: string | null;
  system?: boolean;
  // Test-only extra fields (a thread's channel, chat-reward stub fields).
  [extra: string]: unknown;
}

function makeMessage(overrides: MessageOverrides = {}) {
  const { guildOwner, me, member, guild, author: authorOverride, ...rest } = overrides;
  const theGuild = {
    id: '2',
    name: 'Cazz',
    ownerId: guildOwner ?? '0',
    members: {
      me:
        me === undefined
          ? {
              joinedTimestamp: 0,
              permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers),
              roles: { highest: { position: 8 } },
            }
          : me,
      fetch: vi.fn(async (_userId: string): Promise<typeof plain> => plain),
    },
    bans: {
      create: vi.fn(
        async (_userId: string, _options: { deleteMessageSeconds: number; reason: string }) =>
          ({}) as unknown,
      ),
      remove: vi.fn(async (_userId: string, _reason: string) => null as unknown),
      fetch: vi.fn(async (_options: { user: string; force: boolean }): Promise<unknown> => {
        throw unknownBan();
      }),
    },
  };
  return {
    id: '80',
    guildId: '2' as string | null,
    channelId: '70',
    webhookId: null as string | null,
    system: false,
    author: {
      ...(authorOverride ?? author),
      send: vi.fn(async (_options: MessageCreateOptions): Promise<unknown> => ({})),
    },
    member: member === undefined ? plain : member,
    delete: vi.fn(async (): Promise<unknown> => ({})),
    react: vi.fn(async (_emoji: string): Promise<unknown> => ({})),
    ...rest,
    // `guild` is typed non-null so tests can reach the mocks; the null case is cast.
    guild: guild === null ? (null as unknown as typeof theGuild) : theGuild,
  };
}

/** Discord's answer for a user who is not (or no longer) in the server. */
const unknownMember = () =>
  new DiscordAPIError(
    { code: RESTJSONErrorCodes.UnknownMember, message: 'Unknown Member' },
    RESTJSONErrorCodes.UnknownMember,
    404,
    'GET',
    '/guilds/2/members/5',
    {},
  );

/** Discord's answer for a user who is not banned. */
const unknownBan = () =>
  new DiscordAPIError(
    { code: RESTJSONErrorCodes.UnknownBan, message: 'Unknown Ban' },
    RESTJSONErrorCodes.UnknownBan,
    404,
    'GET',
    '/guilds/2/bans/5',
    {},
  );

/** The text of the honeypot DM card the member was sent. */
function dmText(message: { author: { send: { mock: { calls: unknown[][] } } } }): string {
  const [payload] = message.author.send.mock.calls[0] as [{ components: { toJSON(): unknown }[] }];
  return JSON.stringify(payload.components[0]?.toJSON());
}

let clock: number;
let deps: TriggerDeps & {
  log: Mock<(guildId: string, event: ModEvent) => void>;
  refreshCard: Mock<(guildId: string) => void>;
};

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
  } as never;
  resetGuard();
  resetDmBudget();
  setHoneypot(container.db, '2', '70', 'card-1', 1);
  clock = 10_000_000;
  deps = {
    db: container.db,
    botUserId: 'bot',
    now: () => clock,
    log: vi.fn<(guildId: string, event: ModEvent) => void>(),
    refreshCard: vi.fn<(guildId: string) => void>(),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('handleHoneypotMessage', () => {
  it('softbans with a one hour wipe, unbans, counts and logs', async () => {
    const m = makeMessage();
    m.guild.bans.create.mockImplementationOnce(async () => {
      // The ban wipe is the bot's own deletion: message logs must not copy it.
      expect(isOwnBanPurge('2', '5')).toBe(true);
      return {};
    });
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(m.author.send).toHaveBeenCalledExactlyOnceWith({
      components: [expect.any(Object)],
      flags: MessageFlags.IsComponentsV2,
    });
    expect(dmText(m)).toContain('**softbanned** from **Cazz**');
    expect(m.react).not.toHaveBeenCalled();
    expect(m.guild.bans.create).toHaveBeenCalledWith('5', {
      deleteMessageSeconds: 3600,
      reason: honeypotConfig.banReason,
    });
    expect(m.author.send.mock.invocationCallOrder[0]).toBeLessThan(
      m.guild.bans.create.mock.invocationCallOrder[0] as number,
    );
    expect(m.guild.bans.remove).toHaveBeenCalledWith('5', honeypotConfig.unbanReason);
    expect(honeypot(container.db, '2').kicks).toBe(1);
    expect(deps.refreshCard).toHaveBeenCalledWith('2');
    expect(deps.log).toHaveBeenCalledWith('2', {
      type: 'honeypot_kick',
      userId: '5',
      channelId: '70',
      createdAt: 1_000_000,
      joinedAt: 2_000_000,
      dmSent: true,
      unbanFailed: false,
    });
    expect(m.delete).not.toHaveBeenCalled();
  });

  it('still softbans but skips the DM once the bot-wide DM budget is spent', async () => {
    const [first] = honeypotConfig.dmBudget;
    for (let i = 0; i < (first?.max ?? 0); i++) {
      const m = makeMessage({ author: { ...author, id: `raider-${i}` } });
      expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
      expect(m.author.send).toHaveBeenCalledOnce();
    }
    const m = makeMessage({ author: { ...author, id: 'raider-last' } });
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(m.author.send).not.toHaveBeenCalled();
    expect(m.guild.bans.create).toHaveBeenCalledOnce();
    expect(deps.log).toHaveBeenLastCalledWith('2', expect.objectContaining({ dmSent: false }));
  });

  it('handles a burst from one account once', async () => {
    const messages = Array.from({ length: 5 }, () => makeMessage());
    const outcomes = await Promise.all(messages.map((m) => handleHoneypotMessage(m, deps)));
    expect(outcomes.sort()).toEqual(['busy', 'busy', 'busy', 'busy', 'softbanned']);
    const creates = messages.reduce((n, m) => n + m.guild.bans.create.mock.calls.length, 0);
    expect(creates).toBe(1);
    expect(honeypot(container.db, '2').kicks).toBe(1);
    expect(deps.log).toHaveBeenCalledTimes(1);
  });

  it('ignores the same account for 60 s after the softban', async () => {
    expect(await handleHoneypotMessage(makeMessage(), deps)).toBe('softbanned');
    const finishedAt = clock;
    clock = finishedAt + 59_999;
    expect(await handleHoneypotMessage(makeMessage(), deps)).toBe('busy');
    clock = finishedAt + 60_000;
    expect(await handleHoneypotMessage(makeMessage(), deps)).toBe('softbanned');
    expect(honeypot(container.db, '2').kicks).toBe(2);
  });

  it('ignores messages outside the honeypot, in its threads, in DMs and without a honeypot', async () => {
    const cases = [
      makeMessage({ channelId: '71' }),
      makeMessage({ channelId: 'thread-1', channel: { isThread: () => true, parentId: '70' } }),
      makeMessage({ guildId: null, guild: null }),
      makeMessage({ guildId: '3' }),
    ];
    for (const m of cases) {
      expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
      if (m.guild) expect(m.guild.bans.create).not.toHaveBeenCalled();
      expect(m.delete).not.toHaveBeenCalled();
      expect(m.author.send).not.toHaveBeenCalled();
    }
  });

  it.each<[string, MessageOverrides]>([
    ['a bot', { author: { ...author, bot: true } }],
    ['a webhook', { webhookId: 'w' }],
    ['a system message', { system: true }],
    ['the bot itself', { author: { ...author, id: 'bot' } }],
  ])('ignores %s without sending a DM', async (_name, overrides) => {
    const m = makeMessage(overrides);
    expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
    expect(m.delete).not.toHaveBeenCalled();
    expect(m.author.send).not.toHaveBeenCalled();
    expect(m.react).not.toHaveBeenCalled();
    expect(m.guild.bans.create).not.toHaveBeenCalled();
  });

  it.each<[string, MessageOverrides]>([
    [
      'staff',
      {
        member: {
          ...plain,
          permissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
        },
      },
    ],
    [
      'an admin',
      {
        member: {
          ...plain,
          permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
        },
      },
    ],
    ['the owner', { guildOwner: '5' }],
  ])('notifies %s without kicking them', async (_name, overrides) => {
    const m = makeMessage(overrides);
    expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
    expect(m.delete).not.toHaveBeenCalled();
    expect(m.author.send).toHaveBeenCalledExactlyOnceWith({
      components: [expect.any(Object)],
      flags: MessageFlags.IsComponentsV2,
    });
    expect(dmText(m)).toContain("**weren't kicked** because of your server permissions");
    expect(m.react).toHaveBeenCalledExactlyOnceWith(honeypotConfig.emoji);
    expect(m.guild.bans.create).not.toHaveBeenCalled();
    expect(deps.log).not.toHaveBeenCalled();
    expect(honeypot(container.db, '2').kicks).toBe(0);
  });

  describe('an app posting for a member', () => {
    const app = { id: 'app', bot: true, createdTimestamp: 1 };
    const userInstall = { [ApplicationIntegrationType.UserInstall]: '5' };
    /** An app's public reply to a command `user` ran; the cached member is the app's. */
    function appReply(
      user: { id: string; bot: boolean; createdTimestamp: number },
      owners: Partial<Record<ApplicationIntegrationType, string>> = userInstall,
    ) {
      const invoker = {
        ...user,
        send: vi.fn(async (_o: MessageCreateOptions): Promise<unknown> => ({})),
      };
      const m = makeMessage({
        author: app,
        webhookId: 'app',
        member: { ...plain, roles: { highest: { position: 50 } } },
        interactionMetadata: { user: invoker, authorizingIntegrationOwners: owners },
      });
      return { m, invoker };
    }

    it("reads discord.js's own owners object", async () => {
      const owners = (data: object) =>
        Reflect.construct(AuthorizingIntegrationOwners, [{}, data]) as Partial<
          Record<ApplicationIntegrationType, string>
        >;
      expect(
        userInstalledOnly(owners({ [ApplicationIntegrationType.UserInstall]: '5' }), '5'),
      ).toBe(true);
      // Installed by someone else: a member pressing a button on another user's app message.
      expect(
        userInstalledOnly(owners({ [ApplicationIntegrationType.UserInstall]: '5' }), '6'),
      ).toBe(false);
      expect(
        userInstalledOnly(
          owners({
            [ApplicationIntegrationType.GuildInstall]: '2',
            [ApplicationIntegrationType.UserInstall]: '5',
          }),
          '5',
        ),
      ).toBe(false);
      expect(
        userInstalledOnly(owners({ [ApplicationIntegrationType.GuildInstall]: '2' }), '5'),
      ).toBe(false);
    });

    it.each([
      ['a server-installed bot', { [ApplicationIntegrationType.GuildInstall]: '2' }],
      [
        'an app installed by both',
        {
          [ApplicationIntegrationType.GuildInstall]: '2',
          [ApplicationIntegrationType.UserInstall]: '5',
        },
      ],
      ['an app with no owners', {}],
    ])("ignores %s's replies like any bot message", async (_name, owners) => {
      const { m, invoker } = appReply(author, owners);
      expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
      expect(m.guild.bans.create).not.toHaveBeenCalled();
      expect(m.delete).not.toHaveBeenCalled();
      expect(invoker.send).not.toHaveBeenCalled();
    });

    it("ignores a member pressing a button on another user's app message", async () => {
      // The app is installed on 5's account and posted for 5; 6 pressed its button, so the reply
      // names 6 as the user but 5 as the authorizing owner. 6 chose nothing that posted here.
      const presser = { ...author, id: '6' };
      const { m, invoker } = appReply(presser, { [ApplicationIntegrationType.UserInstall]: '5' });
      expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
      expect(m.guild.members.fetch).not.toHaveBeenCalled();
      expect(m.guild.bans.create).not.toHaveBeenCalled();
      expect(m.delete).not.toHaveBeenCalled();
      expect(invoker.send).not.toHaveBeenCalled();
      expect(deps.log).not.toHaveBeenCalled();
      expect(honeypot(container.db, '2').kicks).toBe(0);
    });

    it('softbans a member using their own installed app, whatever their ID', async () => {
      const user = { ...author, id: '6' };
      const { m, invoker } = appReply(user, { [ApplicationIntegrationType.UserInstall]: '6' });
      expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
      expect(m.guild.members.fetch).toHaveBeenCalledWith('6');
      expect(m.guild.bans.create).toHaveBeenCalledWith('6', expect.anything());
      expect(invoker.send).toHaveBeenCalledOnce();
      expect(m.delete).toHaveBeenCalledOnce();
    });

    it('softbans the member who used the app and deletes the app message', async () => {
      const { m, invoker } = appReply(author);
      m.delete.mockImplementationOnce(async () => {
        expect(isOwnDelete('70', '80')).toBe(true);
        return {};
      });
      expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
      // The member is fetched: the app's member (above the bot) must not decide the hierarchy.
      expect(m.guild.members.fetch).toHaveBeenCalledWith('5');
      expect(m.guild.bans.create).toHaveBeenCalledWith('5', expect.anything());
      expect(invoker.send).toHaveBeenCalledOnce();
      expect(m.author.send).not.toHaveBeenCalled();
      expect(m.delete).toHaveBeenCalledOnce();
      expect(deps.log).toHaveBeenCalledWith(
        '2',
        expect.objectContaining({
          type: 'honeypot_kick',
          userId: '5',
          viaApp: { appId: 'app', appMessageDeleted: true },
        }),
      );
    });

    it('says when the app message could not be deleted', async () => {
      const { m } = appReply(author);
      m.delete.mockRejectedValue(new Error('Missing Permissions'));
      expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
      expect(deps.log).toHaveBeenCalledWith(
        '2',
        expect.objectContaining({ viaApp: { appId: 'app', appMessageDeleted: false } }),
      );
    });

    it('fails closed when Discord does not return the member, so a moderator is never softbanned', async () => {
      const { m, invoker } = appReply(author);
      m.guild.members.fetch.mockRejectedValue(new Error('503 Service Unavailable'));
      expect(await handleHoneypotMessage(m, deps)).toBe('failed');
      expect(m.guild.bans.create).not.toHaveBeenCalled();
      expect(invoker.send).not.toHaveBeenCalled();
      expect(m.delete).toHaveBeenCalledOnce();
      expect(deps.log).toHaveBeenCalledWith('2', {
        type: 'honeypot_failed',
        userId: '5',
        channelId: '70',
        reason: memberUnchecked,
        messageDeleted: true,
      });
      // The burst guard holds: a second message is only deleted, not logged again.
      const { m: next } = appReply(author);
      next.guild.members.fetch.mockRejectedValue(new Error('503 Service Unavailable'));
      expect(await handleHoneypotMessage(next, deps)).toBe('busy');
      expect(deps.log).toHaveBeenCalledOnce();
    });

    it('softbans an app user who already left (Unknown Member)', async () => {
      const { m } = appReply(author);
      m.guild.members.fetch.mockRejectedValue(unknownMember());
      expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
      expect(m.guild.bans.create).toHaveBeenCalledWith('5', expect.anything());
    });

    it('notifies staff who used an app instead of kicking them', async () => {
      const { m, invoker } = appReply(author);
      m.guild.members.fetch.mockResolvedValue({
        ...plain,
        permissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
      });
      expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
      expect(invoker.send).toHaveBeenCalledOnce();
      expect(m.guild.bans.create).not.toHaveBeenCalled();
    });

    it("ignores this bot's own replies and bots that answer other bots", async () => {
      const own = makeMessage({
        author: { ...app, id: 'bot' },
        webhookId: 'bot',
        interactionMetadata: {
          user: { ...author, send: vi.fn() },
          authorizingIntegrationOwners: userInstall,
        },
      });
      expect(await handleHoneypotMessage(own, deps)).toBe('ignored');
      const { m } = appReply({ ...author, bot: true });
      expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
      for (const message of [own, m]) {
        expect(message.guild.bans.create).not.toHaveBeenCalled();
        expect(message.delete).not.toHaveBeenCalled();
      }
    });
  });

  describe('exempt notifications', () => {
    const staff = {
      ...plain,
      permissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
    };

    it('DM the same staff member once per cooldown, but react every time', async () => {
      const first = makeMessage({ member: staff });
      expect(await handleHoneypotMessage(first, deps)).toBe('ignored');
      expect(first.author.send).toHaveBeenCalledOnce();
      clock += honeypotConfig.notifyCooldownMs - 1;
      const again = makeMessage({ member: staff });
      expect(await handleHoneypotMessage(again, deps)).toBe('ignored');
      expect(again.author.send).not.toHaveBeenCalled();
      expect(again.react).toHaveBeenCalledWith(honeypotConfig.emoji);
      clock += 1;
      const later = makeMessage({ member: staff });
      await handleHoneypotMessage(later, deps);
      expect(later.author.send).toHaveBeenCalledOnce();
    });

    it('never use up the raid DM budget meant for softbanned accounts', async () => {
      const [first] = honeypotConfig.dmBudget;
      for (let i = 0; i <= (first?.max ?? 0); i++) {
        const m = makeMessage({ author: { ...author, id: `staff-${i}` }, member: staff });
        await handleHoneypotMessage(m, deps);
        expect(m.author.send).toHaveBeenCalledOnce();
      }
      const caught = makeMessage();
      expect(await handleHoneypotMessage(caught, deps)).toBe('softbanned');
      expect(caught.author.send).toHaveBeenCalledOnce();
    });
  });

  it('still notifies an exempt member when Discord refuses the reaction', async () => {
    const m = makeMessage({ guildOwner: '5' });
    m.react.mockRejectedValue(new Error('Missing Permissions'));
    expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
    expect(m.author.send).toHaveBeenCalledOnce();
    expect(m.delete).not.toHaveBeenCalled();
    expect(m.guild.bans.create).not.toHaveBeenCalled();
  });

  it('fetches an uncached member before deciding', async () => {
    const staff = makeMessage({ member: null });
    staff.guild.members.fetch.mockResolvedValue({
      ...plain,
      permissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
    });
    expect(await handleHoneypotMessage(staff, deps)).toBe('ignored');
    expect(staff.guild.members.fetch).toHaveBeenCalledWith('5');

    const m = makeMessage({ member: null });
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(m.guild.members.fetch).toHaveBeenCalledWith('5');
    expect(deps.log).toHaveBeenCalledWith('2', expect.objectContaining({ joinedAt: 2_000_000 }));
  });

  it('softbans a member who already left by user ID', async () => {
    const m = makeMessage({ member: null });
    m.guild.members.fetch.mockRejectedValue(unknownMember());
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(m.guild.bans.create).toHaveBeenCalledWith('5', {
      deleteMessageSeconds: 3600,
      reason: honeypotConfig.banReason,
    });
    const event = deps.log.mock.calls[0]?.[1] as { joinedAt?: number };
    expect(event.joinedAt).toBeUndefined();
  });

  it('fails closed when an uncached member cannot be fetched, so a moderator is never softbanned', async () => {
    const m = makeMessage({ member: null });
    m.guild.members.fetch.mockRejectedValue(new Error('503 Service Unavailable'));
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(m.guild.bans.create).not.toHaveBeenCalled();
    expect(m.author.send).not.toHaveBeenCalled();
    expect(m.delete).toHaveBeenCalledOnce();
    expect(deps.log).toHaveBeenCalledWith('2', {
      type: 'honeypot_failed',
      userId: '5',
      channelId: '70',
      reason: memberUnchecked,
      messageDeleted: true,
    });
    expect(honeypot(container.db, '2').kicks).toBe(0);
  });

  it.each<[string, MessageOverrides]>([
    ['a webhook', { webhookId: 'hook', author: { ...author, id: 'hook', bot: true } }],
    [
      'a webhook with a person-like author',
      { webhookId: 'hook', author: { ...author, id: 'hook' } },
    ],
    ['a system message', { system: true }],
    ['a bot', { author: { ...author, id: 'other', bot: true } }],
    ['the bot itself', { author: { ...author, id: 'bot', bot: true } }],
    [
      "a server-installed bot's reply",
      {
        author: { ...author, id: 'app', bot: true },
        webhookId: 'app',
        interactionMetadata: {
          user: { ...author, send: vi.fn() },
          authorizingIntegrationOwners: { [ApplicationIntegrationType.GuildInstall]: '2' },
        },
      },
    ],
  ])('ignores %s without looking up a member', async (_name, overrides) => {
    const m = makeMessage({ member: null, ...overrides });
    expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
    expect(m.guild.members.fetch).not.toHaveBeenCalled();
    expect(m.delete).not.toHaveBeenCalled();
    expect(m.react).not.toHaveBeenCalled();
  });

  it('still ignores webhooks and bots without a member when the fetch fails', async () => {
    const hook = makeMessage({
      member: null,
      webhookId: 'hook',
      author: { ...author, id: 'hook' },
    });
    const bot = makeMessage({ member: null, author: { ...author, id: 'other', bot: true } });
    for (const m of [hook, bot]) {
      m.guild.members.fetch.mockRejectedValue(new Error('503 Service Unavailable'));
      expect(await handleHoneypotMessage(m, deps)).toBe('ignored');
      expect(m.delete).not.toHaveBeenCalled();
      expect(m.guild.bans.create).not.toHaveBeenCalled();
    }
    expect(deps.log).not.toHaveBeenCalled();
  });

  it('deletes the message and logs when the member is above the bot', async () => {
    const m = makeMessage({ member: { ...plain, roles: { highest: { position: 8 } } } });
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(m.delete).toHaveBeenCalled();
    expect(m.guild.bans.create).not.toHaveBeenCalled();
    expect(m.author.send).not.toHaveBeenCalled();
    expect(honeypot(container.db, '2').kicks).toBe(0);
    expect(deps.log).toHaveBeenCalledWith('2', {
      type: 'honeypot_failed',
      userId: '5',
      channelId: '70',
      reason: 'their highest role is at or above mine',
      messageDeleted: true,
    });
  });

  it('reports a missing Ban Members', async () => {
    const m = makeMessage({
      me: {
        ...plain,
        permissions: new PermissionsBitField(0n),
        roles: { highest: { position: 8 } },
      },
    });
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(deps.log).toHaveBeenCalledWith(
      '2',
      expect.objectContaining({ type: 'honeypot_failed', reason: 'I lack Ban Members' }),
    );
  });

  it('notes an undeletable message', async () => {
    const m = makeMessage({ member: { ...plain, roles: { highest: { position: 8 } } } });
    m.delete.mockRejectedValue(new Error('Missing Permissions'));
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(deps.log).toHaveBeenCalledWith(
      '2',
      expect.objectContaining({ type: 'honeypot_failed', messageDeleted: false }),
    );
    expect(isOwnDelete(m.channelId, m.id)).toBe(true);
  });

  it('does not suppress a later staff delete after Discord definitively refuses the honeypot delete', async () => {
    const m = makeMessage({ member: { ...plain, roles: { highest: { position: 8 } } } });
    const code = RESTJSONErrorCodes.MissingPermissions;
    m.delete.mockImplementationOnce(async () => {
      expect(isOwnDelete(m.channelId, m.id)).toBe(true);
      throw new DiscordAPIError(
        { code, message: 'Missing Permissions' },
        code,
        403,
        'DELETE',
        '/',
        {},
      );
    });
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(isOwnDelete(m.channelId, m.id)).toBe(false);
  });

  it('deletes later messages from an account it could not ban without logging again', async () => {
    const high = { ...plain, roles: { highest: { position: 8 } } };
    expect(await handleHoneypotMessage(makeMessage({ member: high }), deps)).toBe('failed');
    const second = makeMessage({ member: high });
    expect(await handleHoneypotMessage(second, deps)).toBe('busy');
    expect(second.delete).toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledTimes(1);
  });

  it('deletes every message of a concurrent burst it cannot ban, logging once', async () => {
    const high = { ...plain, roles: { highest: { position: 8 } } };
    const messages = Array.from({ length: 5 }, () => makeMessage({ member: high }));
    const outcomes = await Promise.all(messages.map((m) => handleHoneypotMessage(m, deps)));
    expect(outcomes.sort()).toEqual(['busy', 'busy', 'busy', 'busy', 'failed']);
    for (const m of messages) {
      expect(m.delete).toHaveBeenCalled();
      expect(m.guild.bans.create).not.toHaveBeenCalled();
    }
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(
      '2',
      expect.objectContaining({ type: 'honeypot_failed' }),
    );
    expect(honeypot(container.db, '2').kicks).toBe(0);
  });

  it('deletes a message from a softbanned account that rejoins within the cooldown', async () => {
    expect(await handleHoneypotMessage(makeMessage(), deps)).toBe('softbanned');
    clock += 30_000;
    const again = makeMessage();
    expect(await handleHoneypotMessage(again, deps)).toBe('busy');
    expect(again.delete).toHaveBeenCalled();
    expect(again.guild.bans.create).not.toHaveBeenCalled();
    expect(again.author.send).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(honeypot(container.db, '2').kicks).toBe(1);
  });

  it('still bans when the DM fails', async () => {
    const m = makeMessage();
    m.author.send.mockRejectedValue(new Error('Cannot send messages to this user'));
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(m.guild.bans.create).toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith('2', expect.objectContaining({ dmSent: false }));
  });

  it('still bans when the DM hangs, without leaking a timer', async () => {
    vi.useFakeTimers();
    const m = makeMessage();
    m.author.send.mockReturnValue(new Promise(() => {}));
    const p = handleHoneypotMessage(m, deps);
    await vi.advanceTimersByTimeAsync(honeypotConfig.dmTimeoutMs);
    expect(await p).toBe('softbanned');
    expect(vi.getTimerCount()).toBe(0);
    expect(deps.log).toHaveBeenCalledWith('2', expect.objectContaining({ dmSent: false }));
    vi.useRealTimers();
  });

  it('clears the DM timer on the happy path', async () => {
    vi.useFakeTimers();
    const m = makeMessage();
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('leaves a ban placed while the DM was sent alone', async () => {
    container.moderationOwnDeletes = undefined;
    const m = makeMessage();
    m.author.send.mockImplementationOnce(async () => {
      // A moderator bans them in Discord right now.
      m.guild.bans.fetch.mockResolvedValue({ reason: 'spam' });
      return {};
    });
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(m.guild.bans.fetch).toHaveBeenCalledExactlyOnceWith({ user: '5', force: true });
    expect(m.guild.bans.create).not.toHaveBeenCalled();
    expect(m.guild.bans.remove).not.toHaveBeenCalled();
    expect(m.delete).toHaveBeenCalled();
    expect(isOwnBanPurge('2', '5')).toBe(false);
    expect(honeypot(container.db, '2').kicks).toBe(0);
    expect(deps.refreshCard).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledExactlyOnceWith('2', {
      type: 'honeypot_failed',
      userId: '5',
      channelId: '70',
      reason: alreadyBanned,
      messageDeleted: true,
    });
  });

  it('does not unban someone who is gone because they were just banned', async () => {
    const m = makeMessage({ member: null });
    m.guild.members.fetch.mockRejectedValue(unknownMember());
    m.guild.bans.fetch.mockResolvedValue({ reason: null });
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(m.guild.bans.create).not.toHaveBeenCalled();
    expect(m.guild.bans.remove).not.toHaveBeenCalled();
  });

  it('does not softban when it cannot tell whether they are banned', async () => {
    const m = makeMessage();
    m.guild.bans.fetch.mockRejectedValue(new Error('socket hang up'));
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(m.guild.bans.create).not.toHaveBeenCalled();
    expect(m.guild.bans.remove).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith('2', expect.objectContaining({ reason: banUnchecked }));
  });

  it('logs a failed ban and deletes the message', async () => {
    const m = makeMessage();
    m.guild.bans.create.mockRejectedValue(new Error('Missing Permissions'));
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(m.delete).toHaveBeenCalled();
    expect(m.guild.bans.remove).not.toHaveBeenCalled();
    expect(honeypot(container.db, '2').kicks).toBe(0);
    expect(deps.refreshCard).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith('2', {
      type: 'honeypot_failed',
      userId: '5',
      channelId: '70',
      reason: banRequestFailed,
      messageDeleted: true,
    });
  });

  it('clears the wipe marker only when Discord refused the ban', async () => {
    container.moderationOwnDeletes = undefined;
    const refused = makeMessage();
    refused.guild.bans.create.mockRejectedValue(
      new DiscordAPIError(
        { code: RESTJSONErrorCodes.MissingPermissions, message: 'Missing Permissions' },
        RESTJSONErrorCodes.MissingPermissions,
        403,
        'PUT',
        '/test',
        {},
      ),
    );
    expect(await handleHoneypotMessage(refused, deps)).toBe('failed');
    expect(isOwnBanPurge('2', '5')).toBe(false);

    resetGuard();
    const unsure = makeMessage();
    unsure.guild.bans.create.mockRejectedValue(new Error('socket hang up'));
    expect(await handleHoneypotMessage(unsure, deps)).toBe('failed');
    // The ban may have landed, so its wipe must stay out of the message logs.
    expect(isOwnBanPurge('2', '5')).toBe(true);
  });

  it('skips the softban while a moderation write for the member is running', async () => {
    container.moderationMemberLocks = undefined;
    // A /ban (or a timed ban ending) for this member is in flight.
    expect(lockMember('2', '5')).toBe(true);
    const m = makeMessage();
    expect(await handleHoneypotMessage(m, deps)).toBe('failed');
    expect(m.guild.bans.create).not.toHaveBeenCalled();
    expect(m.guild.bans.remove).not.toHaveBeenCalled();
    expect(m.delete).toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      '2',
      expect.objectContaining({
        type: 'honeypot_failed',
        reason: 'a moderation action for them was already running',
      }),
    );
    // The staff action keeps its guard.
    expect(lockMember('2', '5')).toBe(false);
    unlockMember('2', '5');
  });

  it('holds the member guard during the softban and releases it after success or failure', async () => {
    container.moderationMemberLocks = undefined;
    const m = makeMessage();
    m.guild.bans.create.mockImplementationOnce(async () => {
      expect(lockMember('2', '5')).toBe(false);
      return {};
    });
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(lockMember('2', '5')).toBe(true);
    unlockMember('2', '5');

    resetGuard();
    const broken = makeMessage();
    broken.guild.bans.create.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect(await handleHoneypotMessage(broken, deps)).toBe('failed');
    expect(lockMember('2', '5')).toBe(true);
    unlockMember('2', '5');
  });

  it('flags a failed unban', async () => {
    const m = makeMessage();
    m.guild.bans.remove.mockRejectedValue(new Error('boom'));
    expect(await handleHoneypotMessage(m, deps)).toBe('softbanned');
    expect(deps.log).toHaveBeenCalledWith('2', expect.objectContaining({ unbanFailed: true }));
    expect(honeypot(container.db, '2').kicks).toBe(1);
  });

  it('never throws', async () => {
    const m = makeMessage({ member: null, me: null });
    m.guild.members.fetch.mockRejectedValue(new Error('x'));
    m.author.send.mockRejectedValue(new Error('x'));
    m.guild.bans.create.mockRejectedValue(new Error('x'));
    m.guild.bans.remove.mockRejectedValue(new Error('x'));
    m.delete.mockRejectedValue(new Error('x'));
    await expect(handleHoneypotMessage(m, deps)).resolves.toBe('failed');

    // Even a throwing dependency (the database) is contained.
    resetGuard();
    const broken = {
      ...deps,
      db: {
        select: () => {
          throw new Error('db gone');
        },
      } as never,
    };
    await expect(handleHoneypotMessage(makeMessage(), broken)).resolves.toBe('failed');
    expect(container.logger.warn).toHaveBeenCalled();
  });

  it('finishes the guard when counting the kick throws after the ban', async () => {
    const db = container.db;
    // Reads work (the channel check), writes fail: incrementKicks throws after a good ban.
    const writesFail = {
      ...deps,
      db: new Proxy(db, {
        get(target, property, receiver) {
          if (property === 'insert') {
            return () => {
              throw new Error('disk full');
            };
          }
          return Reflect.get(target, property, receiver);
        },
      }),
    };
    const first = makeMessage();
    await expect(handleHoneypotMessage(first, writesFail)).resolves.toBe('failed');
    expect(first.guild.bans.create).toHaveBeenCalled();
    expect(honeypot(db, '2').kicks).toBe(0);
    expect(container.logger.warn).toHaveBeenCalled();

    clock += honeypotConfig.cooldownMs - 1;
    const again = makeMessage();
    expect(await handleHoneypotMessage(again, deps)).toBe('busy');
    expect(again.delete).toHaveBeenCalled();
    expect(again.guild.bans.create).not.toHaveBeenCalled();

    // Finished, not stuck in flight: the cooldown ends and the account is handled again.
    clock += 1;
    expect(await handleHoneypotMessage(makeMessage(), deps)).toBe('softbanned');
  });
});

describe('honeypot listener', () => {
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  afterEach(() => {
    resetCardSync();
  });

  it('softbans through the messageCreate listener even without a mod log', async () => {
    const stub = makeMessage({
      content: 'hi',
      createdTimestamp: 1000,
      client,
      channel: {
        id: '70',
        type: 0,
        isDMBased: () => false,
        isThread: () => false,
        permissionsFor: () => ({ has: () => true }),
      },
      reply: vi.fn(async () => ({ createdTimestamp: 1042, edit: vi.fn() })),
    });
    client.emit(Events.MessageCreate, stub as never);
    await vi.waitFor(() =>
      expect(stub.guild.bans.create).toHaveBeenCalledWith('5', {
        deleteMessageSeconds: 3600,
        reason: honeypotConfig.banReason,
      }),
    );
    await vi.waitFor(() => expect(honeypot(container.db, '2').kicks).toBe(1));
  });
});
