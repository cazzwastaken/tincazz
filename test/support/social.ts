import { type AttachmentBuilder, Collection, Events } from 'discord.js';
import sharp from 'sharp';
import { expect, vi } from 'vitest';
import type { createClient } from '../../src/client.js';
import { makePng } from './images.js';
import { makeChatInput } from './interaction.js';

type Client = ReturnType<typeof createClient>;

export const cdn = 'https://cdn.discordapp.com';

/** Snowflake-shaped IDs, so prefix arguments parse. */
export const ids = {
  alice: '100000000000000001',
  bob: '100000000000000002',
  carol: '100000000000000003',
  bot: '100000000000000009',
} as const;

const registry = new Map<string, ReturnType<typeof makeUser>>();
let next = 200_000_000_000_000_000n;

/** A user with a fresh snowflake (so per-user cooldowns never carry over between tests). */
export function freshUser(name: string, bot = false) {
  next += 1n;
  return socialUser(String(next), name, bot);
}

/** A user known to `client.users.fetch` once `stubUserFetch` is on. */
export function socialUser(id: string, name = `user${id.slice(-2)}`, bot = false) {
  const user = makeUser(id, name, bot);
  registry.set(id, user);
  return user;
}

const outsiders = new Set<string>();

/** Marks a user made here as not a member of the test server (prefix member lookups fail). */
export function notAMember<T extends { id: string }>(user: T): T {
  outsiders.add(user.id);
  return user;
}

/** The member a prefix message's server has for `user`, or `null` for an outsider. */
function memberOf(user: ReturnType<typeof makeUser> | undefined) {
  if (!user || outsiders.has(user.id)) return null;
  return { user, displayName: user.globalName, displayAvatarURL: user.displayAvatarURL };
}

/** `client.users.fetch` answers the users made here, and Unknown User for anything else. */
export function stubUserFetch(client: Client) {
  vi.spyOn(client.users, 'fetch').mockImplementation((async (id: string) => {
    const user = registry.get(id);
    if (!user) throw new Error('Unknown User');
    return user;
  }) as never);
}

function makeUser(id: string, name: string, bot: boolean) {
  return {
    id,
    bot,
    username: name.toLowerCase(),
    globalName: name,
    toString: () => `<@${id}>`,
    displayAvatarURL: () => `${cdn}/avatars/${id}/a.png`,
  };
}

/** Stubs `fetch` to answer every avatar with a small PNG. */
export async function stubAvatarFetch() {
  const png = await makePng({ width: 32, height: 32 });
  const fetchMock = vi.fn(async (_url: URL | string) => new Response(new Uint8Array(png)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export const fetchedUrls = (fetchMock: { mock: { calls: unknown[][] } }) =>
  fetchMock.mock.calls.map(([url]) => String(url));

/** A prefix message in guild 2 whose author is `author`; `replyTo` is a replied-to message. */
export function socialMessage(
  client: Client,
  content: string,
  author: ReturnType<typeof socialUser>,
  options: { replyTo?: object; guildId?: string } = {},
) {
  const guildId = options.guildId ?? '2';
  return {
    id: `m-${Math.random()}`,
    content,
    createdTimestamp: 1000,
    author,
    member: memberOf(registry.get(author.id)),
    webhookId: null,
    system: false,
    attachments: new Collection(),
    reference: options.replyTo ? { messageId: 'r1', channelId: '3', guildId, type: 0 } : null,
    fetchReference: async () => options.replyTo,
    channelId: '3',
    guildId,
    inGuild: () => true,
    guild: {
      id: guildId,
      members: {
        me: { id: '9' },
        fetchMe: async () => ({ id: '9' }),
        fetch: async (id: string) => {
          const member = memberOf(registry.get(id));
          if (!member) throw new Error('Unknown Member');
          return member;
        },
      },
    },
    channel: {
      id: '3',
      type: 0,
      isDMBased: () => false,
      isThread: () => false,
      isSendable: () => true,
      permissionsFor: () => ({ has: () => true }),
    },
    client,
    reply: vi.fn(async (_options: unknown) => ({})),
  };
}

/** Emits the message and waits for its first reply. */
export async function replyOf(client: Client, message: ReturnType<typeof socialMessage>) {
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled(), { timeout: 8000 });
  return message.reply.mock.calls[0]?.[0] as { content?: string; files?: AttachmentBuilder[] };
}

/** The GIF sent in `options`, checked to be named `name`, as sharp metadata. */
export async function sentGif(options: unknown, name: string) {
  const { files } = options as { files: AttachmentBuilder[] };
  expect(files).toHaveLength(1);
  const [file] = files;
  expect(file?.name).toBe(name);
  if (!Buffer.isBuffer(file?.attachment)) throw new Error('Expected GIF bytes');
  return sharp(file.attachment, { animated: true }).metadata();
}

/** A slash command or context menu interaction by `user`, deferred and edited like a real one. */
export function socialInteraction(
  client: Client,
  commandName: string,
  user: ReturnType<typeof socialUser>,
  init: { options?: Record<string, unknown>; subcommand?: string; guildId?: string } = {},
  extra: object = {},
) {
  const base = makeChatInput(client, {
    commandName,
    userId: user.id,
    options: init.options ?? {},
    subcommand: init.subcommand,
    guildId: init.guildId,
    // `notAMember` users have no member in the interaction's resolved data either.
    absentMembers: [...outsiders],
  });
  return Object.assign(base, {
    user,
    options: {
      ...base.options,
      getAttachment: () => null,
      getUser: (name: string, required?: boolean) => {
        const found = (init.options?.[name] as never) ?? null;
        if (required && !found) throw new Error(`missing ${name}`);
        return found;
      },
    },
    deferReply: vi.fn(async () => {
      base.deferred = true;
    }),
    reply: vi.fn(async (_options: unknown) => undefined),
    editReply: vi.fn(async (_options: unknown) => undefined),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => undefined),
    ...extra,
  });
}
