import { type Client, DiscordAPIError, RESTJSONErrorCodes, Routes } from 'discord.js';
import { vi } from 'vitest';
import { giveaway } from '../../src/features/giveaways/config.js';

export const botId = '1';
const discordEpoch = 1_420_070_400_000n;

/** A Discord snowflake created at `time`, `n` apart from others of the same millisecond. */
export function snowflakeAt(time: number, n = 0): string {
  return ((BigInt(time) - discordEpoch) * 4_194_304n + BigInt(n)).toString();
}

export function apiError(
  code: number,
  status: number,
  method = 'GET',
  route = '/',
): DiscordAPIError {
  return new DiscordAPIError({ message: `Error ${code}`, code }, code, status, method, route, {});
}

export const unknownMessage = () => apiError(RESTJSONErrorCodes.UnknownMessage, 404);
export const missingAccess = () => apiError(RESTJSONErrorCodes.MissingAccess, 403);

export interface FakeMember {
  roles?: string[];
  /** Epoch ms; defaults to long ago. */
  joinedAt?: number;
  premiumSince?: number | null;
  bot?: boolean;
}

export interface FakeMessage {
  id: string;
  channelId: string;
  author: { id: string; bot: boolean };
  content: string;
  edited_timestamp: string | null;
  embeds: unknown[];
  components: unknown[];
  reactions?: unknown[];
  message_reference?: { message_id: string };
}

interface Posted {
  channelId: string;
  body: Record<string, unknown>;
  message: FakeMessage;
}

/**
 * An in-memory Discord behind a stubbed `client.rest` for the giveaway runner: channel messages
 * (posts with nonce deduplication, edits, history pages), guild members, reactions, DMs and member
 * roles. Every REST method is a `vi.fn`, so a test can fail any call once.
 */
export function fakeGiveawayDiscord(clock: () => number, guildId = '10') {
  const messages = new Map<string, FakeMessage>();
  const members = new Map<string, FakeMember | Error>();
  const nonces = new Map<string, FakeMessage>();
  const posts: Posted[] = [];
  const dms: { userId: string; body: Record<string, unknown> }[] = [];
  const roles: { userId: string; roleId: string; add: boolean; reason?: string }[] = [];
  const dmBlocked = new Set<string>();
  let sequence = 0;

  const member = (userId: string) => {
    const found = members.get(userId);
    if (found instanceof Error) throw found;
    if (!found) throw apiError(RESTJSONErrorCodes.UnknownMember, 404);
    return {
      user: { id: userId, username: `user${userId}`, bot: found.bot ?? false },
      roles: found.roles ?? [],
      joined_at: new Date(found.joinedAt ?? 0).toISOString(),
      premium_since:
        found.premiumSince === undefined || found.premiumSince === null
          ? null
          : new Date(found.premiumSince).toISOString(),
    };
  };

  /** Newest first, like Discord, from `before` on. */
  const history = vi.fn((channelId: string, query: URLSearchParams) => {
    const before = query.get('before');
    const limit = Number(query.get('limit') ?? 50);
    return [...messages.values()]
      .filter((m) => m.channelId === channelId && (!before || BigInt(m.id) < BigInt(before)))
      .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
      .slice(0, limit);
  });
  const reactors = vi.fn((_query: URLSearchParams) => [] as { id: string; bot?: boolean }[]);

  /** A page of the member list: ascending IDs after the cursor, departed members left out. */
  const memberList = (query: URLSearchParams) => {
    const after = BigInt(query.get('after') ?? 0);
    return [...members]
      .filter(([userId, found]) => !(found instanceof Error) && BigInt(userId) > after)
      .sort(([a], [b]) => (BigInt(a) > BigInt(b) ? 1 : -1))
      .slice(0, Number(query.get('limit') ?? 1))
      .map(([userId]) => member(userId));
  };

  const get = vi.fn(async (route: string, options?: { query?: URLSearchParams }) => {
    if (route === Routes.guildMembers(guildId))
      return memberList(options?.query ?? new URLSearchParams());
    const channelMessages = /^\/channels\/([^/]+)\/messages$/.exec(route);
    if (channelMessages)
      return history(channelMessages[1] as string, options?.query ?? new URLSearchParams());
    if (route.includes('/reactions/')) return reactors(options?.query ?? new URLSearchParams());
    const message = /^\/channels\/[^/]+\/messages\/([^/]+)$/.exec(route);
    if (message) {
      const found = messages.get(message[1] as string);
      if (!found) throw unknownMessage();
      return found;
    }
    const memberId = new RegExp(`^/guilds/${guildId}/members/(\\d+)$`).exec(route)?.[1];
    if (memberId) return member(memberId);
    throw new Error(`Unexpected GET ${route}`);
  });

  const post = vi.fn(async (route: string, options: { body: Record<string, unknown> }) => {
    const { body } = options;
    if (route === Routes.userChannels()) return { id: `dm${body.recipient_id as string}` };
    const dm = /^\/channels\/dm(\d+)\/messages$/.exec(route);
    if (dm) {
      const userId = dm[1] as string;
      if (dmBlocked.has(userId))
        throw apiError(RESTJSONErrorCodes.CannotSendMessagesToThisUser, 403);
      dms.push({ userId, body });
      return { id: snowflakeAt(clock(), ++sequence) };
    }
    const channel = /^\/channels\/([^/]+)\/messages$/.exec(route);
    if (!channel) throw new Error(`Unexpected POST ${route}`);
    const nonce = body.nonce as string | undefined;
    const seen = nonce === undefined ? undefined : nonces.get(nonce);
    if (seen && body.enforce_nonce) return seen;
    const reference = body.message_reference as { message_id: string } | undefined;
    const message: FakeMessage = {
      id: snowflakeAt(clock(), ++sequence),
      channelId: channel[1] as string,
      author: { id: botId, bot: true },
      content: (body.content as string | undefined) ?? '',
      edited_timestamp: null,
      embeds: [],
      components: (body.components as unknown[] | undefined) ?? [],
      ...(reference ? { message_reference: reference } : {}),
    };
    messages.set(message.id, message);
    if (nonce !== undefined) nonces.set(nonce, message);
    posts.push({ channelId: message.channelId, body, message });
    return message;
  });

  const patch = vi.fn(async (route: string, options: { body: Record<string, unknown> }) => {
    const id = /^\/channels\/[^/]+\/messages\/([^/]+)$/.exec(route)?.[1];
    const found = id === undefined ? undefined : messages.get(id);
    if (!found) throw unknownMessage();
    found.content = (options.body.content as string | null) ?? '';
    found.components = options.body.components as unknown[];
    found.embeds = [];
    found.edited_timestamp = new Date(clock()).toISOString();
    return { ...found };
  });

  const roleChange = (add: boolean) =>
    vi.fn(async (route: string, options?: { reason?: string }) => {
      const match = /^\/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/.exec(route);
      if (!match) throw new Error(`Unexpected role route ${route}`);
      roles.push({
        userId: match[1] as string,
        roleId: match[2] as string,
        add,
        reason: options?.reason,
      });
    });
  const put = roleChange(true);
  const remove = roleChange(false);

  /** The gateway caches: members of the server and users, by ID. */
  const cachedMembers = new Map<string, { displayName: string }>();
  const cachedUsers = new Map<string, { globalName: string | null; username: string }>();
  const guild: {
    name: string;
    members: { cache: typeof cachedMembers };
    available?: boolean;
    memberCount?: number;
    roles?: { cache: Set<string> };
  } = { name: 'Test server', members: { cache: cachedMembers } };
  const client = {
    user: { id: botId, bot: true },
    rest: { get, post, patch, put, delete: remove },
    isReady: () => true,
    guilds: { cache: new Map([[guildId, guild]]) },
    users: { cache: cachedUsers },
  } as unknown as Client<true>;

  /** Puts an existing post (a card from before, or a legacy one) at `id`. */
  const seed = (id: string, channelId: string, over: Partial<FakeMessage> = {}) => {
    const message: FakeMessage = {
      id,
      channelId,
      author: { id: botId, bot: true },
      content: '',
      edited_timestamp: null,
      embeds: [],
      components: [],
      ...over,
    };
    messages.set(id, message);
    return message;
  };

  return {
    client,
    get,
    post,
    patch,
    put,
    delete: remove,
    history,
    reactors,
    messages,
    members,
    posts,
    dms,
    roles,
    dmBlocked,
    cachedMembers,
    cachedUsers,
    /** The server as the gateway caches it; unset fields are unknown to the bot. */
    guild,
    /** Makes the server available with exactly these roles cached. */
    haveRoles: (...roleIds: string[]) => {
      guild.available = true;
      guild.roles = { cache: new Set(roleIds) };
    },
    seed,
    /** The channel posts that reply to a giveaway post: winner announcements. */
    announcements: () => posts.filter((p) => p.body.message_reference !== undefined),
    /** Members who can win: in the server, with these facts. */
    join: (...userIds: string[]) => {
      for (const userId of userIds) members.set(userId, {});
    },
  };
}

/** A legacy 🎉 reaction as a message carries it. */
export const entryReactionOf = (normal: number, burst = 0) => ({
  emoji: { id: null, name: giveaway.emoji },
  me: true,
  count: normal + burst,
  count_details: { normal, burst },
});
