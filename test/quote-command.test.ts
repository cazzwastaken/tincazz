import { container } from '@sapphire/framework';
import {
  Collection,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
} from 'discord.js';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import {
  conversationTimeline,
  decodeRestyleButton,
  encodeRestyleButton,
  limits,
  messages,
  quoteThemeNames,
  quoteThemes,
  quoteUsage,
  type RestyleButton,
  writtenByPerson,
} from '../src/features/imaging/index.js';
import { quoteTimeline } from '../src/features/imaging/quote.js';
import { addBotText } from '../src/features/install/index.js';
import { errorReply } from '../src/features/ui/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makePng } from './support/images.js';
import { makeButton, makeChatInput, makeMe } from './support/interaction.js';

// Sapphire keeps global state, so a second client in the same process loses its built-in
// preconditions. Share one client across the tests in this file.
let client: ReturnType<typeof createClient>;
let png: Buffer;

const avatar = 'https://cdn.discordapp.com/avatars/40/abc.png';
const guildId = '200000000000000000';
const channelId = '300000000000000000';
const messageId = '400000000000000000';
const link = (guild: string) => `https://discord.com/channels/${guild}/${channelId}/${messageId}`;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  // Registration normally runs on ready and maps the context menu name to the command.
  const commands = client.stores.get('commands');
  const quote = commands.get('quote');
  if (!quote?.registerApplicationCommands) throw new Error('quote command not loaded');
  await quote.registerApplicationCommands(quote.applicationCommandRegistry);
  for (const name of quote.applicationCommandRegistry.contextMenuCommands) {
    commands.aliases.set(name, quote);
  }
  png = await makePng({ width: 64, height: 64 });
});

beforeEach(() => {
  // A channel fetch would go over REST, which needs a token.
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
  const fetchMock = vi.fn(
    async () => new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** A message to quote: by default text only, from a member with a role colour. */
function targetMessage({
  content = 'hello <@41> this is a message',
  image = false,
  guild = guildId,
}: {
  content?: string;
  image?: boolean;
  guild?: string;
} = {}) {
  const attachments = new Collection<string, unknown>();
  if (image) {
    attachments.set('1', {
      url: 'https://cdn.discordapp.com/attachments/1/2/cat.gif',
      contentType: 'image/gif',
    });
  }
  const displayAvatarURL = vi.fn((_options: unknown) => avatar);
  return {
    id: messageId,
    content,
    createdTimestamp: Date.UTC(2026, 10, 21, 14, 32),
    author: { id: '40', username: 'cazz_', displayName: 'cazz', displayAvatarURL },
    member: { displayName: 'Cazz', displayHexColor: '#e91e63', displayAvatarURL },
    webhookId: null,
    guildId: guild,
    channelId,
    attachments,
    embeds: [],
    stickers: new Collection(),
    mentions: {
      users: new Collection([['41', { id: '41', globalName: 'Tin', username: 'tin' }]]),
      members: null,
      roles: new Collection(),
      channels: new Collection(),
    },
  };
}

const allPermissions = PermissionsBitField.All;
const readOnly = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;

/** A guild with one text channel holding `target`, and per-member permissions in it. */
function guildWith(
  target: unknown,
  { userPermissions = allPermissions, botPermissions = readOnly } = {},
) {
  const channel = {
    id: channelId,
    guildId,
    type: 0,
    isTextBased: () => true,
    permissionsFor: (member: { id: string }) =>
      new PermissionsBitField(member.id === 'me' ? botPermissions : userPermissions),
    messages: { fetch: vi.fn(async (id: string) => (id === messageId ? target : null)) },
  };
  const guild = {
    id: guildId,
    ownerId: '0',
    channels: {
      cache: new Collection([[channelId, channel]]),
      fetch: vi.fn(async () => {
        throw new Error('Unknown Channel');
      }),
    },
    roles: { cache: new Map() },
    members: {
      me: makeMe(),
      cache: new Map(),
      fetch: vi.fn(async (id: string) => ({ id })),
      fetchMe: vi.fn(async () => makeMe()),
    },
  };
  return { guild, channel };
}

/** A `?quote` message in the channel of `guildWith`. */
function prefixMessage(
  content: string,
  userId: string,
  {
    guild = guildWith(null).guild,
    canAttach = true,
    replyTo = null,
    unfetchableReply = false,
  }: {
    guild?: unknown;
    canAttach?: boolean;
    replyTo?: unknown;
    /** a reply to a message that cannot be fetched (deleted) */
    unfetchableReply?: boolean;
  } = {},
) {
  return {
    id: 'm1',
    content,
    createdTimestamp: 1000,
    author: { bot: false, id: userId, username: 'invoker', toString: () => `<@${userId}>` },
    webhookId: null,
    system: false,
    attachments: new Collection<string, unknown>(),
    stickers: new Collection<string, unknown>(),
    embeds: [],
    mentions: {
      users: new Collection<string, unknown>(),
      members: null,
      roles: new Collection<string, unknown>(),
      channels: new Collection<string, unknown>(),
    },
    reference: replyTo || unfetchableReply ? { messageId, channelId, guildId, type: 0 } : null,
    fetchReference: vi.fn(async () => replyTo),
    channelId,
    member: null,
    guild,
    guildId,
    inGuild: () => true,
    channel: {
      id: channelId,
      type: 0,
      isDMBased: () => false,
      isThread: () => false,
      isSendable: () => true,
      sendTyping: vi.fn(async () => undefined),
      // Sapphire needs View Channel and Send Messages to run a command at all.
      permissionsFor: () => ({
        has: (bit: bigint) => bit !== PermissionFlagsBits.AttachFiles || canAttach,
      }),
    },
    client,
    reply: vi.fn(async (_options: unknown) => ({})),
  };
}

function slashInGuild(userId: string, guild: unknown, options: Record<string, unknown>) {
  const base = makeChatInput(client, { commandName: 'quote', userId, options, guildId, guild });
  const interaction = Object.assign(base, {
    channelId,
    deferReply: vi.fn(async () => {
      interaction.deferred = true;
    }),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => undefined),
    editReply: vi.fn(async (_options: unknown) => undefined),
  });
  return interaction;
}

function contextMenu(userId: string, guild: unknown, target: unknown) {
  return Object.assign(slashInGuild(userId, guild, {}), {
    commandName: 'Quote message',
    isChatInputCommand: () => false,
    isContextMenuCommand: () => true,
    isMessageContextMenuCommand: () => true,
    isUserContextMenuCommand: () => false,
    targetId: messageId,
    targetMessage: target,
  });
}

const runPrefix = async (message: ReturnType<typeof prefixMessage>) => {
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled(), { timeout: 15000 });
};

const runSlash = async (interaction: ReturnType<typeof slashInGuild>) => {
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(
    () =>
      expect(
        interaction.editReply.mock.calls.length + interaction.followUp.mock.calls.length,
      ).toBeGreaterThan(0),
    { timeout: 15000 },
  );
};

const sentFile = (calls: unknown[][]) =>
  (calls[0]?.[0] as { files?: { name: string }[] } | undefined)?.files?.[0]?.name;

describe('registration', () => {
  it('registers /quote with a required message option and the Quote message menu', () => {
    const quote = client.stores.get('commands').get('quote');
    expect(quote?.applicationCommandRegistry.contextMenuCommands.has('Quote message')).toBe(true);
    expect(client.stores.get('commands').get('Quote message')).toBe(quote);
    expect(quote?.options.cooldownDelay).toBe(limits.cooldownMs);
  });
});

describe('?quote', () => {
  it('quotes the replied-to message with a 512 px avatar', async () => {
    const fetchMock = stubFetch();
    const target = targetMessage();
    const message = prefixMessage('?quote', 'q1', { replyTo: target });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(message.channel.sendTyping).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(avatar);
    expect(target.member.displayAvatarURL).toHaveBeenCalledWith({
      size: 512,
      extension: 'png',
      forceStatic: true,
    });
  }, 30_000);

  it('ignores the images of a message with text: only the avatar is downloaded', async () => {
    const fetchMock = stubFetch();
    const message = prefixMessage('?quote', 'q2', {
      replyTo: targetMessage({ content: 'look at this', image: true }),
    });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(avatar);
  }, 30_000);

  it('refuses a message without text', async () => {
    const fetchMock = stubFetch();
    const message = prefixMessage('?quote', 'q3', {
      replyTo: targetMessage({ content: '', image: true }),
    });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(messages.quoteNoText);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a message over the limit', async () => {
    const fetchMock = stubFetch();
    const message = prefixMessage('?quote', 'q4', {
      replyTo: targetMessage({ content: 'a'.repeat(limits.quoteChars + 1) }),
    });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(messages.quoteTooLong);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('quotes a linked message', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage());
    const message = prefixMessage(`?quote ${link(guildId)}`, 'q5', { guild });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(channel.messages.fetch).toHaveBeenCalledWith(messageId);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('looks a bare ID up in the current channel', async () => {
    stubFetch();
    const { guild, channel } = guildWith(targetMessage());
    const message = prefixMessage(`?quote ${messageId}`, 'q6', { guild });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(channel.messages.fetch).toHaveBeenCalledWith(messageId);
  }, 30_000);

  it('prefers a link over the replied-to message', async () => {
    stubFetch();
    const { guild, channel } = guildWith(targetMessage());
    const message = prefixMessage(`?quote ${messageId}`, 'q7', {
      guild,
      replyTo: targetMessage({ content: 'the reply' }),
    });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(message.fetchReference).not.toHaveBeenCalled();
    expect(channel.messages.fetch).toHaveBeenCalledWith(messageId);
  }, 30_000);

  it('refuses a linked message in a channel the invoker cannot read', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage(), {
      userPermissions: PermissionFlagsBits.ViewChannel,
    });
    const message = prefixMessage(`?quote ${link(guildId)}`, 'q8', { guild });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(messages.messageNotFound);
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a linked message in a channel the bot cannot read', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage(), {
      botPermissions: PermissionFlagsBits.ViewChannel,
    });
    const message = prefixMessage(`?quote ${link(guildId)}`, 'q9', { guild });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(messages.messageNotFound);
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a link to another guild without looking it up', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage());
    const message = prefixMessage(`?quote ${link('999999999999999999')}`, 'q10', { guild });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(messages.messageNotFound);
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so when the replied-to message cannot be found', async () => {
    const fetchMock = stubFetch();
    const message = prefixMessage('?quote', 'q11', { unfetchableReply: true });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(messages.messageNotFound);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('replies with the usage when there is no source', async () => {
    const fetchMock = stubFetch();
    const message = prefixMessage('?quote', 'q12');
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(quoteUsage('?'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['free text', '?quote i never said this', null],
    ['a mention and text', '?quote <@40> i never said this', null],
    ['text as a reply', '?quote i never said this', 'reply'],
    ['a link and text', `?quote ${messageId} i never said this`, null],
  ])('never attributes %s to anyone', async (_name, content, reply) => {
    const fetchMock = stubFetch();
    const message = prefixMessage(content, `q13-${_name}`, {
      replyTo: reply ? targetMessage() : null,
    });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(quoteUsage('?'));
    expect(message.fetchReference).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for Attach Files when the bot lacks it', async () => {
    const fetchMock = stubFetch();
    const message = prefixMessage('?quote', 'q14', {
      canAttach: false,
      replyTo: targetMessage(),
    });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(messages.noAttachFiles);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('/quote', () => {
  it('defers publicly then edits in one quote.gif', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage());
    const interaction = slashInGuild('s1', guild, { message: link(guildId) });
    await runSlash(interaction);

    expect(interaction.deferReply).toHaveBeenCalledWith();
    expect(sentFile(interaction.editReply.mock.calls)).toBe('quote.gif');
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(channel.messages.fetch).toHaveBeenCalledWith(messageId);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('refuses a message without text', async () => {
    const fetchMock = stubFetch();
    const { guild } = guildWith(targetMessage({ content: '   ', image: true }));
    const interaction = slashInGuild('s2', guild, { message: messageId });
    await runSlash(interaction);

    expect(interaction.deleteReply).toHaveBeenCalled();
    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.quoteNoText));
    expect(interaction.editReply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a message in a channel the invoker cannot view', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage(), {
      userPermissions: PermissionFlagsBits.ReadMessageHistory,
    });
    const interaction = slashInGuild('s3', guild, { message: link(guildId) });
    await runSlash(interaction);

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.messageNotFound));
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses something that is not a message link', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage());
    const interaction = slashInGuild('s4', guild, { message: 'i never said this' });
    await runSlash(interaction);

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.messageNotFound));
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the Quote message context menu', () => {
  it('defers and quotes the message directly', async () => {
    const fetchMock = stubFetch();
    const target = targetMessage();
    const { guild } = guildWith(target);
    const interaction = contextMenu('x1', guild, target);
    await runSlash(interaction);

    expect(interaction.deferReply).toHaveBeenCalledWith();
    expect(sentFile(interaction.editReply.mock.calls)).toBe('quote.gif');
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(target.member.displayAvatarURL).toHaveBeenCalledWith({
      size: 512,
      extension: 'png',
      forceStatic: true,
    });
  }, 30_000);

  it('refuses a message without text', async () => {
    const fetchMock = stubFetch();
    const target = targetMessage({ content: '' });
    const { guild } = guildWith(target);
    const interaction = contextMenu('x2', guild, target);
    await runSlash(interaction);

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.quoteNoText));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a message from another guild', async () => {
    const fetchMock = stubFetch();
    const target = targetMessage({ guild: '999999999999999999' });
    const { guild } = guildWith(target);
    const interaction = contextMenu('x3', guild, target);
    await runSlash(interaction);

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.messageNotFound));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('who can be quoted', () => {
  it.each([
    ['a bot', { bot: true }, {}],
    ['a webhook', {}, { webhookId: '77' }],
    ['a system notice', {}, { system: true }],
  ])('refuses %s', (_name, author, extra) => {
    const target = targetMessage();
    const message = { ...target, ...extra, author: { ...target.author, ...author } };
    expect(writtenByPerson(message as never)).toBe(false);
  });

  it('accepts a person', () => {
    expect(writtenByPerson(targetMessage() as never)).toBe(true);
  });

  it('answers a context menu on a bot message without downloading anything', async () => {
    const fetchMock = stubFetch();
    const target = targetMessage();
    const bot = { ...target, author: { ...target.author, bot: true } };
    const quote = client.stores.get('commands').get('quote');
    const interaction = {
      isMessageContextMenuCommand: () => true,
      targetMessage: bot,
      guildId,
      guild: guildWith(bot).guild,
      user: { id: '50' },
      deferReply: vi.fn(async () => undefined),
      deleteReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
    };
    await quote?.contextMenuRun?.(interaction as never, {} as never);
    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.quoteNotPerson));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/** The GIF a reply carried, and its page count: a single quote and a conversation differ. */
async function sentPages(calls: unknown[][], index = 0) {
  const file = (calls[index]?.[0] as { files?: { attachment: Buffer }[] } | undefined)?.files?.[0];
  if (!file) return 0;
  return (await sharp(file.attachment).metadata()).pages ?? 1;
}

/** The restyle button states of a reply, decoded. */
const sentButtons = (calls: unknown[][], index = 0) => {
  const rows = (calls[index]?.[0] as { components?: { toJSON(): unknown }[] } | undefined)
    ?.components;
  return (rows ?? []).flatMap((row) =>
    (row.toJSON() as { components: { custom_id?: string }[] }).components.map((c) =>
      decodeRestyleButton(c.custom_id ?? ''),
    ),
  );
};

/** The plain text content of a reply, if any. */
const sentContent = (calls: unknown[][]) =>
  (calls[0]?.[0] as { content?: string } | undefined)?.content;

const id = (n: number) => `40000000000000000${n}`;

/** A message of a reply chain: `replyTo` is the ID it replies to. */
function chainMessage(n: number, replyTo: number | null, over: Record<string, unknown> = {}) {
  return {
    ...targetMessage({ content: `message number ${n}` }),
    id: id(n),
    system: false,
    reference: replyTo === null ? null : { messageId: id(replyTo), channelId, guildId, type: 0 },
    ...over,
  };
}

/** A guild whose channel holds `stored` messages by ID. */
function guildHolding(
  stored: { id: string }[],
  permissions: { userPermissions?: bigint; botPermissions?: bigint } = {},
) {
  const { guild, channel } = guildWith(null, permissions);
  const byId = new Map(stored.map((message) => [message.id, message]));
  channel.messages.fetch = vi.fn(async (wanted: string) => {
    const found = byId.get(wanted);
    if (!found) throw new Error('Unknown Message');
    return found as never;
  });
  return { guild, channel };
}

describe('themes', () => {
  it('?quote <theme> renders in that theme, with restyle buttons for the invoker', async () => {
    stubFetch();
    const userId = '700000000000000001';
    const message = prefixMessage('?quote Sunset', userId, { replyTo: targetMessage() });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(sentButtons(message.reply.mock.calls)).toEqual([
      { action: 'next', theme: 'sunset', chain: 1, channelId, messageId, userId },
      { action: 'random', theme: 'sunset', chain: 1, channelId, messageId, userId },
    ]);
  }, 30_000);

  it('/quote theme: renders in that theme', async () => {
    stubFetch();
    const { guild } = guildWith(targetMessage());
    const interaction = slashInGuild('700000000000000002', guild, {
      message: link(guildId),
      theme: 'neon',
    });
    await runSlash(interaction);

    expect(sentFile(interaction.editReply.mock.calls)).toBe('quote.gif');
    expect(sentButtons(interaction.editReply.mock.calls)[0]).toMatchObject({ theme: 'neon' });
    expect(interaction.followUp).not.toHaveBeenCalled();
  }, 30_000);

  it('registers the theme choices and the chain range', () => {
    const quote = client.stores.get('commands').get('quote');
    let data: { options?: Record<string, unknown>[] } = {};
    quote?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (builder: SlashCommandBuilder) => unknown) => {
        const builder = new SlashCommandBuilder();
        build(builder);
        data = builder.toJSON() as never;
      },
      registerContextMenuCommand: () => undefined,
    } as never);
    const option = (name: string) => data.options?.find((o) => o.name === name);
    expect(option('message')).toMatchObject({ required: true });
    expect(option('theme')).toMatchObject({
      required: false,
      choices: quoteThemeNames.map((name) => ({ name: quoteThemes[name].label, value: name })),
    });
    expect(option('chain')).toMatchObject({
      required: false,
      min_value: 2,
      max_value: limits.quoteChainMessages,
    });
  });
});

describe('reply chains', () => {
  it('?quote chain quotes the conversation, stopping at a bot message', async () => {
    stubFetch();
    const bot = chainMessage(1, null, { author: { ...targetMessage().author, bot: true } });
    const m2 = chainMessage(2, 1);
    const m3 = chainMessage(3, 2);
    const { guild, channel } = guildHolding([bot, m2, m3]);
    const message = prefixMessage('?quote chain', '700000000000000003', { guild, replyTo: m3 });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(channel.messages.fetch.mock.calls.map((call) => call[0])).toEqual([id(2), id(1)]);
    expect(await sentPages(message.reply.mock.calls)).toBe(conversationTimeline(2).length);
    expect(sentContent(message.reply.mock.calls)).toBeUndefined();
    expect(sentButtons(message.reply.mock.calls)[0]).toMatchObject({ chain: 5, messageId: id(3) });
  }, 30_000);

  it('caps the chain at the depth asked for, without fetching further', async () => {
    stubFetch();
    const stored = [1, 2, 3, 4, 5, 6].map((n) => chainMessage(n, n === 1 ? null : n - 1));
    const { guild, channel } = guildHolding(stored);
    const interaction = slashInGuild('c2', guild, { message: id(6), chain: 3 });
    await runSlash(interaction);

    expect(sentFile(interaction.editReply.mock.calls)).toBe('quote.gif');
    // the target itself, then two parents
    expect(channel.messages.fetch.mock.calls.map((call) => call[0])).toEqual([id(6), id(5), id(4)]);
    expect(await sentPages(interaction.editReply.mock.calls)).toBe(conversationTimeline(3).length);
  }, 30_000);

  it('says privately why a chain asked for has only the one message', async () => {
    stubFetch();
    const { guild } = guildHolding([chainMessage(1, null)]);
    const interaction = slashInGuild('c3', guild, { message: id(1), chain: 4 });
    await runSlash(interaction);

    expect(sentFile(interaction.editReply.mock.calls)).toBe('quote.gif');
    expect(await sentPages(interaction.editReply.mock.calls)).toBe(quoteTimeline().length);
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalled());
    const note = interaction.followUp.mock.calls[0]?.[0] as never;
    expect(cardText(note)).toBe(messages.quoteChainNotReply);
    expect((note as { flags: number }).flags & MessageFlags.Ephemeral).toBeTruthy();
  }, 30_000);

  it('stops at a deleted message', async () => {
    stubFetch();
    const m3 = chainMessage(3, 2);
    const { guild } = guildHolding([m3]);
    const message = prefixMessage('?quote chain:3', 'c4', { guild, replyTo: m3 });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(sentContent(message.reply.mock.calls)).toBe(`-# ${messages.quoteChainMissing}`);
  }, 30_000);

  it('quotes just the message, without buttons, where the bot cannot read the history', async () => {
    stubFetch();
    const m1 = chainMessage(1, null);
    const m2 = chainMessage(2, 1);
    const { guild, channel } = guildHolding([m1, m2], {
      botPermissions: PermissionFlagsBits.ViewChannel,
    });
    const message = prefixMessage('?quote chain', 'c5', { guild, replyTo: m2 });
    await runPrefix(message);

    expect(sentFile(message.reply.mock.calls)).toBe('quote.gif');
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(sentContent(message.reply.mock.calls)).toBe(`-# ${messages.quoteChainUnreadable}`);
    expect(sentButtons(message.reply.mock.calls)).toEqual([]);
  }, 30_000);

  it('refuses free text even next to chain and a theme', async () => {
    const fetchMock = stubFetch();
    const message = prefixMessage('?quote chain sunset i never said this', 'c6', {
      replyTo: targetMessage(),
    });
    await runPrefix(message);

    expect(cardText(message.reply.mock.calls[0]?.[0] as never)).toBe(quoteUsage('?'));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the context menu without the bot', () => {
  it('quotes the message it was given, with no buttons (they could not refetch it)', async () => {
    stubFetch();
    const target = targetMessage();
    const interaction = Object.assign(contextMenu('x9', null, target), { guild: null });
    await runSlash(interaction);

    expect(sentFile(interaction.editReply.mock.calls)).toBe('quote.gif');
    expect(sentButtons(interaction.editReply.mock.calls)).toEqual([]);
  }, 30_000);
});

describe('restyle buttons', () => {
  /** A different maker per test: restyles by one person are throttled. */
  let maker = 500000000000000000n;
  const nextMaker = () => String(++maker);

  function press(
    userId: string,
    state: Partial<RestyleButton>,
    guild: unknown,
    by = userId,
    message: Record<string, unknown> = {},
  ) {
    const customId = encodeRestyleButton({
      action: 'next',
      theme: 'classic',
      chain: 1,
      channelId,
      messageId,
      userId: by,
      ...state,
    });
    const base = makeButton(client, { customId, userId, guildId });
    const interaction = Object.assign(base, {
      message: { ...base.message, ...message },
      guild,
      channelId,
      deferUpdate: vi.fn(async () => {
        interaction.deferred = true;
      }),
    });
    client.emit(Events.InteractionCreate, interaction as never);
    return interaction;
  }

  it('re-renders the quote in place in the next theme', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage());
    const interaction = press(nextMaker(), {}, guild);
    await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalled(), { timeout: 15000 });

    expect(interaction.deferUpdate).toHaveBeenCalled();
    expect(channel.messages.fetch).toHaveBeenCalledWith(messageId);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const edit = interaction.editReply.mock.calls[0]?.[0] as { attachments: unknown[] };
    expect(edit.attachments).toEqual([]);
    expect(sentFile(interaction.editReply.mock.calls)).toBe('quote.gif');
    expect(sentButtons(interaction.editReply.mock.calls)[0]).toMatchObject({ theme: 'light' });
  }, 30_000);

  it('answers anyone else privately and renders nothing', async () => {
    const fetchMock = stubFetch();
    const { guild } = guildWith(targetMessage());
    const interaction = press('600000000000000000', { action: 'random' }, guild, nextMaker());
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalled(), { timeout: 10_000 });

    expect(interaction.reply).toHaveBeenCalledWith(errorReply(messages.quoteRestyleNotYours));
    expect(interaction.deferUpdate).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says privately when the message is gone', async () => {
    const fetchMock = stubFetch();
    const { guild } = guildWith(null);
    const interaction = press(nextMaker(), {}, guild);
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalled(), { timeout: 10_000 });

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.quoteRestyleGone));
    // the dead buttons go
    expect(interaction.editReply).toHaveBeenCalledWith({ components: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a message the presser can no longer read as gone, without fetching it', async () => {
    const fetchMock = stubFetch();
    const { guild, channel } = guildWith(targetMessage(), {
      userPermissions: PermissionFlagsBits.ViewChannel,
    });
    const interaction = press(nextMaker(), {}, guild);
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalled(), { timeout: 10_000 });

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.quoteRestyleGone));
    expect(interaction.editReply).toHaveBeenCalledWith({ components: [] });
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('re-applies the person-written rule', async () => {
    const fetchMock = stubFetch();
    const target = targetMessage();
    const { guild } = guildWith({ ...target, author: { ...target.author, bot: true } });
    const interaction = press(nextMaker(), {}, guild);
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalled(), { timeout: 10_000 });

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.quoteNotPerson));
    expect(interaction.editReply).toHaveBeenCalledWith({ components: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retires the buttons of a message edited down to nothing', async () => {
    stubFetch();
    const { guild } = guildWith(targetMessage({ content: '' }));
    const interaction = press(nextMaker(), {}, guild);
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalled(), { timeout: 10_000 });

    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.quoteNoText));
    expect(interaction.editReply).toHaveBeenCalledWith({ components: [] });
  });

  it('redraws a whole chain, keeping its depth, and clears a prefix note that no longer applies', async () => {
    const fetchMock = stubFetch();
    const stored = [chainMessage(1, null), chainMessage(2, 1), chainMessage(3, 2)];
    const { guild, channel } = guildHolding(stored);
    const interaction = press(nextMaker(), { chain: 3, messageId: id(3), theme: 'ocean' }, guild);
    await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalled(), { timeout: 20_000 });

    expect(channel.messages.fetch.mock.calls.map((call) => call[0])).toEqual([id(3), id(2), id(1)]);
    // one avatar download for the one author
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await sentPages(interaction.editReply.mock.calls)).toBe(conversationTimeline(3).length);
    expect(sentButtons(interaction.editReply.mock.calls)[0]).toMatchObject({
      theme: 'aurora',
      chain: 3,
      messageId: id(3),
    });
    expect(sentContent(interaction.editReply.mock.calls)).toBe('');
  }, 30_000);

  it('refreshes the small-print note of a prefix quote', async () => {
    stubFetch();
    const { guild } = guildHolding([chainMessage(1, null)]);
    const interaction = press(nextMaker(), { chain: 3, messageId: id(1) }, guild);
    await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalled(), { timeout: 15_000 });

    expect(sentContent(interaction.editReply.mock.calls)).toBe(`-# ${messages.quoteChainNotReply}`);
    expect(interaction.followUp).not.toHaveBeenCalled();
  }, 30_000);

  it('sends the note of a /quote reply privately and leaves its content alone', async () => {
    stubFetch();
    const { guild } = guildHolding([chainMessage(1, null)]);
    const who = nextMaker();
    const interaction = press(who, { chain: 3, messageId: id(1) }, guild, who, {
      interactionMetadata: { id: '1' },
    });
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalled(), { timeout: 15_000 });

    expect(sentContent(interaction.editReply.mock.calls)).toBeUndefined();
    const note = interaction.followUp.mock.calls[0]?.[0] as never;
    expect(cardText(note)).toBe(messages.quoteChainNotReply);
    expect((note as { flags: number }).flags & MessageFlags.Ephemeral).toBeTruthy();
  }, 30_000);

  it('keeps the buttons while the presser is busy, and when a redraw times out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      // the avatar download hangs until the job's timeout aborts it
      const fetchMock = vi.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const { guild } = guildWith(targetMessage());
      const who = nextMaker();
      const first = press(who, {}, guild);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled(), { timeout: 10_000 });

      // past the restyle cooldown, but the first redraw still holds the person's job
      vi.setSystemTime(Date.now() + 2 * limits.quoteRestyleCooldownMs);
      const second = press(who, { action: 'random' }, guild);
      await vi.waitFor(() => expect(second.followUp).toHaveBeenCalled(), { timeout: 10_000 });
      expect(second.followUp).toHaveBeenCalledWith(errorReply(messages.busyUser));
      expect(second.editReply).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(limits.jobTimeoutMs);
      await vi.waitFor(() => expect(first.followUp).toHaveBeenCalled(), { timeout: 10_000 });
      expect(first.followUp).toHaveBeenCalledWith(errorReply(messages.timeout));
      expect(first.editReply).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('answers privately once, and logs once, when a redraw fails unexpectedly', async () => {
    stubFetch();
    const error = vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
    const broken = Object.defineProperty({ ...targetMessage() }, 'author', {
      get() {
        throw new Error('boom');
      },
    });
    const { guild } = guildWith(broken);
    const interaction = press(nextMaker(), {}, guild);
    // Logged last, when Sapphire hands the error to its listeners.
    await vi.waitFor(() => expect(error).toHaveBeenCalled(), { timeout: 10_000 });
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalled());

    expect(interaction.followUp).toHaveBeenCalledExactlyOnceWith(
      errorReply('Something went wrong running that. It has been logged.'),
    );
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('throttles a second restyle by the same person', async () => {
    stubFetch();
    const { guild } = guildWith(targetMessage());
    const who = nextMaker();
    const first = press(who, {}, guild);
    // the slot is taken before the first press defers, so press again right then (a render can
    // outlast the cooldown on a loaded machine)
    await vi.waitFor(() => expect(first.deferUpdate).toHaveBeenCalled(), { timeout: 10_000 });
    const second = press(who, {}, guild);
    await vi.waitFor(() => expect(second.reply).toHaveBeenCalled(), { timeout: 10_000 });

    expect(second.reply).toHaveBeenCalledWith(errorReply(messages.quoteRestyleTooFast));
    expect(second.deferUpdate).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(first.editReply).toHaveBeenCalled(), { timeout: 15_000 });
  }, 30_000);

  it('answers privately in a server without the bot', async () => {
    stubFetch();
    const interaction = press(nextMaker(), {}, null);
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalled(), { timeout: 10_000 });

    expect(interaction.reply).toHaveBeenCalledWith(errorReply(addBotText));
    expect(interaction.editReply).not.toHaveBeenCalled();
  });
});
