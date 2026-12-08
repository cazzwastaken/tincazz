import { type AttachmentBuilder, Collection, Events } from 'discord.js';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { avatarUsage, messages } from '../src/features/imaging/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makeGif, makePng } from './support/images.js';
import { makeChatInput } from './support/interaction.js';

const other = '111111111111111111';
const replied = '222222222222222222';
const unknown = '333333333333333333';
const cdn = 'https://cdn.discordapp.com/avatars';

let client: ReturnType<typeof createClient>;
let png: Buffer;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  // Registration normally runs on ready and maps the context menu name to the command.
  const commands = client.stores.get('commands');
  const avatar = commands.get('avatar');
  if (!avatar?.registerApplicationCommands) throw new Error('avatar command not loaded');
  await avatar.registerApplicationCommands(avatar.applicationCommandRegistry);
  for (const name of avatar.applicationCommandRegistry.contextMenuCommands) {
    commands.aliases.set(name, avatar);
  }
  png = await makePng({ width: 64, height: 64 });
});

beforeEach(() => {
  vi.spyOn(client.channels, 'fetch').mockResolvedValue({
    type: 0,
    isDMBased: () => false,
    isThread: () => false,
  } as never);
  vi.spyOn(client.users, 'fetch').mockRejectedValue(new Error('Unknown User'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubFetch() {
  const fetchMock = vi.fn(async (_url: URL) => new Response(new Uint8Array(png)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** A user or member with an animated avatar: `.png` only if a static image is asked for. */
function animated(id: string, kind = 'user') {
  return {
    id,
    bot: false,
    toString: () => `<@${id}>`,
    displayAvatarURL: (options?: { forceStatic?: boolean }) =>
      `${cdn}/${id}/${kind}.${options?.forceStatic ? 'png' : 'gif'}`,
  };
}

function guildStub() {
  return {
    id: '2',
    members: {
      me: { id: '9' },
      fetchMe: async () => ({ id: '9' }),
      cache: new Map(),
      fetch: vi.fn(async (id: string) => {
        if (id === unknown) throw new Error('Unknown Member');
        return Object.assign(animated(id, 'server'), { user: animated(id) });
      }),
    },
  };
}

function prefixMessage(content: string, authorId: string, replyTo?: string | null) {
  return {
    id: 'm1',
    content,
    createdTimestamp: 1000,
    author: animated(authorId),
    member: null,
    webhookId: null,
    system: false,
    attachments: new Collection([
      ['1', { url: 'https://cdn.discordapp.com/attachments/1/2/cat.png', contentType: null }],
    ]),
    reference: replyTo === undefined ? null : { messageId: 'target', channelId: '3', guildId: '2' },
    fetchReference: vi.fn(async () => {
      if (replyTo === null) throw new Error('Unknown Message');
      return {
        guildId: '2',
        guild: guildStub(),
        author: animated(replyTo as string),
        member: null,
        webhookId: null,
      };
    }),
    channelId: '3',
    guildId: '2',
    inGuild: () => true,
    guild: guildStub(),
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

async function run(message: ReturnType<typeof prefixMessage>) {
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled());
  return message.reply.mock.calls[0]?.[0];
}

async function expectAvatarGif(options: unknown, frames = 1) {
  const { files } = options as { files: AttachmentBuilder[] };
  const [file] = files;
  expect(file?.name).toBe('avatar.gif');
  if (!Buffer.isBuffer(file?.attachment)) throw new Error('Expected GIF bytes');
  const meta = await sharp(file.attachment, { animated: true }).metadata();
  expect(meta).toMatchObject({ format: 'gif', width: 64 });
  expect(meta.pages ?? 1).toBe(frames);
}

const fetched = (mock: ReturnType<typeof stubFetch>) => String(mock.mock.calls[0]?.[0]);

describe('avatar command', () => {
  it.each(['?avatar', '?av'])('%s gives the caller their own avatar', async (content) => {
    const fetchMock = stubFetch();
    const author = `5${content.length}`;
    await expectAvatarGif(await run(prefixMessage(content, author)));
    expect(fetched(fetchMock)).toBe(`${cdn}/${author}/server.gif`);
  });

  it('keeps an animated avatar animated, with its timing', async () => {
    const delay = [70, 120, 210];
    const gif = await makeGif({ width: 64, height: 64, frames: 3, delay, loop: 0 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array(gif))),
    );
    const options = await run(prefixMessage('?av', '54321'));
    await expectAvatarGif(options, 3);
    const { files } = options as { files: AttachmentBuilder[] };
    const meta = await sharp(files[0]?.attachment as Buffer, { animated: true }).metadata();
    expect(meta).toMatchObject({ delay, loop: 0 });
  });

  it('?av in reply to a message gives its author', async () => {
    const fetchMock = stubFetch();
    await expectAvatarGif(await run(prefixMessage('?av', '61', replied)));
    expect(fetched(fetchMock)).toBe(`${cdn}/${replied}/server.gif`);
  });

  it('a named user wins over a reply', async () => {
    const fetchMock = stubFetch();
    await expectAvatarGif(await run(prefixMessage(`?avatar <@${other}>`, '62', replied)));
    expect(fetched(fetchMock)).toBe(`${cdn}/${other}/server.gif`);
  });

  it('uses the account avatar of someone who is not a member', async () => {
    const fetchMock = stubFetch();
    vi.spyOn(client.users, 'fetch').mockResolvedValue(animated(unknown) as never);
    await expectAvatarGif(await run(prefixMessage(`?avatar ${unknown}`, '63')));
    expect(fetched(fetchMock)).toBe(`${cdn}/${unknown}/user.gif`);
  });

  it.each([
    ['an unknown user', `?avatar ${unknown}`, undefined, messages.userNotFound],
    ['a deleted reply', '?avatar', null, messages.messageNotFound],
    ['other words', '?avatar please', undefined, avatarUsage('?')],
  ] as const)('refuses %s', async (_name, content, replyTo, expected) => {
    const fetchMock = stubFetch();
    const message = prefixMessage(content, `7${expected.length}`, replyTo);
    expect(cardText(await run(message))).toBe(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['yourself', {}, `${cdn}/81/user.gif`, '81'],
    ['another user', { user: animated(other) }, `${cdn}/${other}/user.gif`, '82'],
  ])('/avatar gives %s', async (_name, options, url, userId) => {
    const fetchMock = stubFetch();
    const base = makeChatInput(client, { commandName: 'avatar', userId, options });
    const interaction = Object.assign(base, { user: animated(userId) });
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalled());
    await expectAvatarGif(interaction.editReply.mock.calls[0]?.[0]);
    expect(fetched(fetchMock)).toBe(url);
  });

  it('the Avatar user menu gives the clicked user', async () => {
    const fetchMock = stubFetch();
    const base = makeChatInput(client, { commandName: 'Avatar', userId: '83' });
    const interaction = Object.assign(base, {
      isChatInputCommand: () => false,
      isContextMenuCommand: () => true,
      isUserContextMenuCommand: () => true,
      isMessageContextMenuCommand: () => false,
      commandType: 2,
      targetUser: animated(other),
      targetMember: animated(other, 'server'),
    });
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalled());
    await expectAvatarGif(interaction.editReply.mock.calls[0]?.[0]);
    expect(fetched(fetchMock)).toBe(`${cdn}/${other}/server.gif`);
  });
});
