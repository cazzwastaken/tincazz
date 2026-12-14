import { container } from '@sapphire/framework';
import { type AttachmentBuilder, Collection, Events, MessageReferenceType } from 'discord.js';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { setAiChatEnabled } from '../src/features/ai-chat/index.js';
import {
  defaultBounty,
  formatBounty,
  noMentionNames,
  ripOp,
  sanitizeTemplateText,
  type TemplateContext,
  templateText,
  wantedOp,
  watermarkUsage,
} from '../src/features/imaging/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makePng } from './support/images.js';
import { makeChatInput } from './support/interaction.js';

const cdn = 'https://cdn.discordapp.com';
const attachment = { url: `${cdn}/attachments/1/2/cat.png`, contentType: 'image/png' };

let client: ReturnType<typeof createClient>;
let png: Buffer;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  png = await makePng({ width: 64, height: 48 });
});

beforeEach(() => {
  vi.spyOn(client.channels, 'fetch').mockResolvedValue({
    type: 0,
    isDMBased: () => false,
    isThread: () => false,
  } as never);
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

const fetchedUrl = (fetchMock: ReturnType<typeof stubFetch>) =>
  String(fetchMock.mock.calls[0]?.[0]);

function user(id: string) {
  return {
    id,
    bot: false,
    username: `user${id}`,
    globalName: null,
    toString: () => `<@${id}>`,
    displayAvatarURL: () => `${cdn}/avatars/${id}/a.png`,
  };
}

function prefixMessage(
  content: string,
  authorId: string,
  options: { attachment?: boolean; reference?: object | null } = {},
) {
  const attachments = options.attachment === false ? [] : [['1', attachment] as const];
  return {
    id: 'm1',
    content,
    createdTimestamp: 1000,
    author: user(authorId),
    member: null,
    webhookId: null,
    system: false,
    attachments: new Collection(attachments),
    reference: null as object | null,
    fetchReference: async () => options.reference ?? null,
    mentions: {
      users: new Collection(),
      members: new Collection(),
      roles: new Collection(),
      channels: new Collection(),
    },
    channelId: '3',
    guildId: '2',
    inGuild: () => true,
    guild: {
      id: '2',
      members: {
        me: { id: '9' },
        fetchMe: async () => ({ id: '9' }),
        fetch: async () => {
          throw new Error('Unknown Member');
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

async function replyOf(message: ReturnType<typeof prefixMessage>) {
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled(), { timeout: 10_000 });
  return message.reply.mock.calls[0]?.[0];
}

async function sentGif(options: unknown, name: string) {
  const { files } = options as { files: AttachmentBuilder[] };
  expect(files).toHaveLength(1);
  const [file] = files;
  expect(file?.name).toBe(name);
  if (!Buffer.isBuffer(file?.attachment)) throw new Error('Expected GIF bytes');
  return sharp(file.attachment, { animated: true }).metadata();
}

function interaction(commandName: string, userId: string, options: Record<string, unknown> = {}) {
  const base = makeChatInput(client, { commandName, userId, options });
  return Object.assign(base, {
    user: user(userId),
    options: {
      ...base.options,
      getAttachment: (name: string) => (options[name] as never) ?? null,
    },
    deferReply: vi.fn(async () => {
      base.deferred = true;
    }),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => undefined),
  });
}

async function runSlash(slash: ReturnType<typeof interaction>) {
  client.emit(Events.InteractionCreate, slash as never);
  await vi.waitFor(
    () =>
      expect(slash.editReply.mock.calls.length + slash.reply.mock.calls.length).toBeGreaterThan(0),
    { timeout: 10_000 },
  );
}

const context = (subject?: { id: string; name: string }): TemplateContext => ({
  ...(subject ? { subject } : {}),
  invokerId: '42',
  text: (raw, field) => sanitizeTemplateText(raw, field, noMentionNames),
});

describe('template text from the command', () => {
  it('wanted defaults to the user name and their bounty, the invoker for a picture', () => {
    const someone = { id: '123456789012345678', name: 'Someone' };
    expect(wantedOp('', '', context(someone))).toEqual({
      kind: 'wanted',
      name: 'Someone',
      reward: formatBounty(defaultBounty(someone.id)),
    });
    expect(wantedOp('Boss', '5k', context(someone))).toEqual({
      kind: 'wanted',
      name: 'Boss',
      reward: '$5,000',
    });
    expect(wantedOp('', '', context())).toEqual({
      kind: 'wanted',
      name: '',
      reward: formatBounty(defaultBounty('42')),
    });
  });

  it('rip adds the years only for a user', () => {
    const now = Date.UTC(2026, 0, 1);
    expect(ripOp('', 'gg', context({ id: '175928847299117063', name: 'A' }), now)).toEqual({
      kind: 'rip',
      name: 'A',
      years: '2016 – 2026',
      epitaph: 'gg',
    });
    expect(ripOp('Bob', '', context(), now)).toEqual({
      kind: 'rip',
      name: 'Bob',
      years: '',
      epitaph: '',
    });
  });
});

describe('template slash commands', () => {
  it('/triggered with nothing given uses the invoker', async () => {
    const fetchMock = stubFetch();
    const slash = interaction('triggered', 't1');
    await runSlash(slash);
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/t1/a.png`);
    const meta = await sentGif(slash.editReply.mock.calls[0]?.[0], 'triggered.gif');
    expect(meta.pages).toBe(10);
  });

  it('/wanted refuses an over-long reward privately, before fetching', async () => {
    const fetchMock = stubFetch();
    const slash = interaction('wanted', 't2', {
      reward: 'x'.repeat(templateText.reward.chars + 1),
    });
    await runSlash(slash);
    expect(slash.deferReply).not.toHaveBeenCalled();
    expect(cardText((slash.reply.mock.calls as unknown[][])[0]?.[0])).toContain(
      'Keep the reward under',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('/watermark stamps an attached image with the chosen style', async () => {
    const fetchMock = stubFetch();
    const slash = interaction('watermark', 't3', {
      style: 'shutterstock',
      image: { ...attachment, name: 'cat.png' },
    });
    await runSlash(slash);
    expect(fetchedUrl(fetchMock)).toBe(attachment.url);
    const meta = await sentGif(slash.editReply.mock.calls[0]?.[0], 'shutterstock.gif');
    expect(meta.width).toBe(256);
  });

  it('/rip with a user buries that user', async () => {
    const fetchMock = stubFetch();
    const slash = interaction('rip', 't4', { user: user('t5') });
    await runSlash(slash);
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/t5/a.png`);
    await sentGif(slash.editReply.mock.calls[0]?.[0], 'rip.gif');
  });
});

describe('template prefix commands', () => {
  it('a watermark alias picks the style', async () => {
    const fetchMock = stubFetch();
    const meta = await sentGif(await replyOf(prefixMessage('?ifunny', 'p1')), 'ifunny.gif');
    expect(meta.height).toBeGreaterThan(48);
    expect(fetchedUrl(fetchMock)).toBe(attachment.url);
  });

  it('an unknown watermark shows the usage without fetching', async () => {
    const fetchMock = stubFetch();
    for (const content of ['?watermark sparkle', '?watermark', '?hypercam bandicam']) {
      const reply = await replyOf(prefixMessage(content, `p-${content}`));
      expect(cardText(reply as never)).toBe(watermarkUsage('?'));
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('?jail with no source uses the author', async () => {
    const fetchMock = stubFetch();
    const reply = await replyOf(prefixMessage('?jail', 'p2', { attachment: false }));
    await sentGif(reply, 'jail.gif');
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/p2/a.png`);
  });

  it('?rip as a reply to a text message buries its author', async () => {
    const fetchMock = stubFetch();
    const target = {
      id: 'm0',
      guildId: '2',
      content: 'famous last words',
      author: user('p4'),
      member: null,
      webhookId: null,
      attachments: new Collection(),
      embeds: [],
      stickers: new Collection(),
    };
    const message = prefixMessage('?rip died of cringe', 'p3', {
      attachment: false,
      reference: target,
    });
    message.reference = {
      messageId: 'm0',
      channelId: '3',
      guildId: '2',
      type: MessageReferenceType.Default,
    };
    await sentGif(await replyOf(message), 'rip.gif');
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/p4/a.png`);
  });

  it('?frame takes a style and a caption', async () => {
    stubFetch();
    await sentGif(await replyOf(prefixMessage('?frame polaroid best day', 'p5')), 'polaroid.gif');
  });

  it('?wanted refuses a reward over the limit', async () => {
    const fetchMock = stubFetch();
    const reply = await replyOf(
      prefixMessage(`?wanted ${'x'.repeat(templateText.reward.chars + 1)}`, 'p6'),
    );
    expect(cardText(reply as never)).toContain('Keep the reward under');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a mention is left to AI chat where it answers', async () => {
    const botId = '123456789012345678';
    const fetchMock = stubFetch();
    const previous = { id: client.id, aiChat: container.aiChat, db: container.db };
    client.id = botId;
    container.db = openDatabase(':memory:');
    container.aiChat = {} as never;
    setAiChatEnabled(container.db, '2', true, 1);
    try {
      const command = client.stores.get('commands').get('wanted');
      if (!command?.messageRun) throw new Error('wanted command not loaded');
      const run = vi.spyOn(command, 'messageRun');
      const message = prefixMessage(`<@${botId}> wanted to ask something`, 'p7', {
        attachment: false,
      });
      client.emit(Events.MessageCreate, message as never);
      await vi.waitFor(() => expect(run).toHaveBeenCalled(), { timeout: 5000 });
      await run.mock.results[0]?.value;
      expect(message.reply).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      client.id = previous.id;
      container.aiChat = previous.aiChat;
      container.db = previous.db;
    }
  });
});
