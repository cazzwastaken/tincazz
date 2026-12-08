import { Collection, Events, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { limits, messages, quoteUsage, writtenByPerson } from '../src/features/imaging/index.js';
import { errorReply } from '../src/features/ui/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makePng } from './support/images.js';
import { makeChatInput, makeMe } from './support/interaction.js';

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
