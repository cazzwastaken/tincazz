import type { SapphireClient } from '@sapphire/framework';
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  type Attachment,
  AttachmentFlags,
  ChannelType,
  ChatInputCommandInteraction,
  Collection,
  Events,
  InteractionContextType,
  InteractionType,
  MessageContextMenuCommandInteraction,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { messages } from '../src/features/imaging/index.js';
import { errorReply } from '../src/features/ui/index.js';
import { testEnv } from './support/env.js';
import { makePng } from './support/images.js';
import { makeChatInput, makeMe } from './support/interaction.js';

// Sapphire stores are global. Load one client and dispatch through its real listeners.
let client: SapphireClient;
let png: Uint8Array<ArrayBuffer>;

const guildId = '200000000000000000';
const channelId = '300000000000000000';
const targetId = '1300000000000000000';
const targetAuthorId = '400000000000000040';
const lookup = `https://discord.com/channels/${guildId}/${channelId}/${targetId}`;
const foreignGuildId = '700000000000000000';
const foreignChannelId = '710000000000000000';
const avatarHash = '1234567890abcdef1234567890abcdef';
const avatarUrl = (userId: string) =>
  `https://cdn.discordapp.com/avatars/${userId}/${avatarHash}.png`;
const ownImage = 'https://cdn.discordapp.com/attachments/1/2/upload.png';
const targetImage = 'https://cdn.discordapp.com/attachments/1/3/target.png';
const linkedImage = 'https://media.tenor.com/abc/still.png';
const spoilerImage = 'https://cdn.discordapp.com/attachments/1/4/SPOILER_secret.png';
const nonImageLink = 'https://cdn.discordapp.com/attachments/1/5/notes.png';
const spoilerAttachments = [
  { metadata: 'filename only', image: spoilerImage, flags: 0 },
  { metadata: 'flag only', image: targetImage, flags: AttachmentFlags.IsSpoiler },
];
const knownMedia = new Set([
  ownImage,
  targetImage,
  linkedImage,
  spoilerImage,
  avatarUrl(targetAuthorId),
]);

// Distinct invokers keep Sapphire cooldowns and the imaging queue's per-user guard independent.
let nextUser = 0;
function freshUser() {
  const id = `5000000000000${String(++nextUser).padStart(5, '0')}`;
  knownMedia.add(avatarUrl(id));
  return id;
}

// Avatar URLs from discord.js include a size parameter; the chosen avatar is what matters here.
const mediaPath = (url: string | URL) => String(url).replace(/\?.*$/, '');
const fetchMedia = vi.fn(async (url: string | URL) => {
  const path = mediaPath(url);
  if (path === nonImageLink) {
    return new Response('meeting notes', { headers: { 'content-type': 'text/plain' } });
  }
  if (!knownMedia.has(path)) throw new Error(`Unexpected media request: ${url}`);
  return new Response(png, { headers: { 'content-type': 'image/png' } });
});

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  // Registration on ready maps context menu names to their command. No Discord login is needed.
  const commands = client.stores.get('commands');
  const command = commands.get('greentext');
  if (!command?.registerApplicationCommands) throw new Error('greentext command not loaded');
  await command.registerApplicationCommands(command.applicationCommandRegistry);
  for (const menu of command.applicationCommandRegistry.contextMenuCommands) {
    commands.aliases.set(menu, command);
  }
  png = new Uint8Array(await makePng({ width: 64, height: 48 }));
});

beforeEach(() => {
  fetchMedia.mockClear();
  vi.stubGlobal('fetch', fetchMedia);
  vi.spyOn(client.channels, 'fetch').mockRejectedValue(new Error('Missing Access'));
  vi.spyOn(client.users, 'fetch').mockRejectedValue(new Error('Unknown User'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function expectGif(payload: unknown, ...sources: string[]) {
  const files = (payload as { files?: { name: string; attachment: Buffer }[] } | undefined)?.files;
  expect(files?.map((file) => file.name)).toEqual(['greentext.gif']);
  expect(files?.[0]?.attachment.toString('ascii', 0, 6)).toMatch(/^GIF8[79]a$/);
  expect(fetchMedia.mock.calls.map(([url]) => mediaPath(url))).toEqual(sources);
}

function attachments(url?: string) {
  const items = new Collection<
    string,
    Pick<Attachment, 'url' | 'name' | 'contentType' | 'spoiler'>
  >();
  if (url) {
    items.set('1', {
      url,
      name: url.slice(url.lastIndexOf('/') + 1),
      contentType: 'image/png',
      spoiler: false,
    });
  }
  return items;
}
const mentions = () => ({
  users: new Collection(),
  members: null,
  roles: new Collection(),
  channels: new Collection(),
});
const memberAvatar = (id: string) => ({
  id,
  displayName: 'Member',
  displayAvatarURL: () => avatarUrl(id),
});
const author = (id: string) => ({
  ...memberAvatar(id),
  bot: false,
  username: 'user',
  toString: () => `<@${id}>`,
});

function targetMessage({
  text = 'an eyewitness account',
  image,
}: {
  text?: string;
  image?: string;
} = {}) {
  return {
    id: targetId,
    content: text,
    guildId,
    channelId,
    createdTimestamp: 1000,
    author: author(targetAuthorId),
    member: memberAvatar(targetAuthorId),
    webhookId: null,
    system: false,
    attachments: attachments(image),
    embeds: [],
    stickers: new Collection(),
    mentions: mentions(),
  };
}

function guildWith(target: ReturnType<typeof targetMessage> | null, canRead = true) {
  const me = makeMe();
  const channel = {
    id: channelId,
    guildId,
    type: ChannelType.GuildText,
    isDMBased: () => false,
    isThread: () => false,
    isSendable: () => true,
    isTextBased: () => true,
    sendTyping: vi.fn(async () => undefined),
    permissionsFor: (member: { id: string }) =>
      new PermissionsBitField(
        member.id === me.id || canRead
          ? PermissionsBitField.All
          : PermissionFlagsBits.ReadMessageHistory,
      ),
    messages: { fetch: vi.fn(async (id: string) => (id === targetId ? target : null)) },
  };
  const guild = {
    id: guildId,
    channels: { cache: new Collection([[channelId, channel]]) },
    members: {
      me,
      fetchMe: vi.fn(async () => me),
      fetch: vi.fn(async (id: string) => memberAvatar(id)),
      cache: new Collection(),
    },
    roles: { cache: new Collection() },
  };
  return { guild, channel };
}

function prefix(
  content: string,
  {
    target = null,
    image,
  }: { target?: ReturnType<typeof targetMessage> | null; image?: string } = {},
) {
  const userId = freshUser();
  const { guild, channel } = guildWith(target);
  return {
    id: 'm1',
    createdTimestamp: 1000,
    content,
    guildId,
    channelId,
    guild,
    channel,
    client,
    author: author(userId),
    member: memberAvatar(userId),
    webhookId: null,
    system: false,
    inGuild: () => true,
    attachments: attachments(image),
    stickers: new Collection(),
    embeds: [],
    mentions: mentions(),
    reference: target ? { messageId: targetId, channelId, guildId, type: 0 } : null,
    fetchReference: vi.fn(async () => target),
    reply: vi.fn(async (_payload: unknown) => ({})),
  };
}

async function runPrefix(message: ReturnType<typeof prefix>) {
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled(), { timeout: 15_000 });
  return message.reply.mock.calls[0]?.[0];
}

function stubResponses<T extends { deferred: boolean; replied: boolean }>(interaction: T) {
  const responses = {
    deferReply: vi.fn(async () => {
      interaction.deferred = true;
    }),
    reply: vi.fn(async (_payload: unknown) => {
      interaction.replied = true;
    }),
    editReply: vi.fn(async (_payload: unknown) => undefined),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_payload: unknown) => undefined),
  };
  return Object.assign(interaction, responses, { responses });
}

async function runInteraction(interaction: {
  responses: ReturnType<typeof stubResponses>['responses'];
}) {
  client.emit(Events.InteractionCreate, interaction as never);
  const { reply, editReply, followUp } = interaction.responses;
  await vi.waitFor(
    () =>
      expect(
        reply.mock.calls.length + editReply.mock.calls.length + followUp.mock.calls.length,
      ).toBeGreaterThan(0),
    { timeout: 15_000 },
  );
  return editReply.mock.calls[0]?.[0] ?? followUp.mock.calls[0]?.[0] ?? reply.mock.calls[0]?.[0];
}

const rawUser = (id: string) => ({
  id,
  username: 'user',
  discriminator: '0',
  global_name: null,
  avatar: avatarHash,
});

// Real discord.js objects exercise raw members and resolved messages without a cached guild/channel.
function userInstallPayload(userId: string) {
  return {
    id: `9000000000000${userId.slice(-5)}`,
    application_id: '600000000000000000',
    type: InteractionType.ApplicationCommand,
    token: 'interaction-token',
    version: 1,
    locale: 'en-US',
    app_permissions: '0',
    entitlements: [],
    authorizing_integration_owners: { '1': userId },
    guild_id: foreignGuildId,
    member: {
      user: rawUser(userId),
      roles: [],
      joined_at: '2024-01-01T00:00:00.000Z',
      permissions: '2248473465835073',
      deaf: false,
      mute: false,
      flags: 0,
    },
    channel: { id: foreignChannelId, type: ChannelType.GuildText, guild_id: foreignGuildId },
    context: InteractionContextType.Guild,
  };
}

function rawAttachment(url: string, flags = 0) {
  return {
    id: '810000000000000001',
    filename: url.slice(url.lastIndexOf('/') + 1),
    size: 1000,
    url,
    proxy_url: url,
    content_type: 'image/png',
    flags,
  };
}

function slashOutsideGuild({
  image,
  link,
  flags,
}: {
  image?: string;
  link?: string;
  flags?: number;
} = {}) {
  const attachment = image ? rawAttachment(image, flags) : null;
  const options: { name: string; type: ApplicationCommandOptionType; value: string }[] = [
    { name: 'text', type: ApplicationCommandOptionType.String, value: 'it works on my machine' },
  ];
  if (link) options.push({ name: 'link', type: ApplicationCommandOptionType.String, value: link });
  if (attachment) {
    options.push({
      name: 'image',
      type: ApplicationCommandOptionType.Attachment,
      value: attachment.id,
    });
  }
  return stubResponses(
    Reflect.construct(ChatInputCommandInteraction, [
      client,
      {
        ...userInstallPayload(freshUser()),
        data: {
          id: '800000000000000001',
          name: 'greentext',
          type: ApplicationCommandType.ChatInput,
          options,
          resolved: attachment ? { attachments: { [attachment.id]: attachment } } : undefined,
        },
      },
    ]) as ChatInputCommandInteraction,
  );
}

function menu({
  text = 'guess what happened',
  image,
  flags,
}: {
  text?: string;
  image?: string;
  flags?: number;
}) {
  return stubResponses(
    Reflect.construct(MessageContextMenuCommandInteraction, [
      client,
      {
        ...userInstallPayload(freshUser()),
        data: {
          id: '800000000000000002',
          name: 'Greentext message',
          type: ApplicationCommandType.Message,
          target_id: targetId,
          resolved: {
            messages: {
              [targetId]: {
                id: targetId,
                channel_id: foreignChannelId,
                author: rawUser(targetAuthorId),
                content: text,
                timestamp: '2026-11-21T14:32:00.000Z',
                edited_timestamp: null,
                tts: false,
                mention_everyone: false,
                mentions: [],
                mention_roles: [],
                attachments: image ? [rawAttachment(image, flags)] : [],
                embeds: [],
                pinned: false,
                type: 0,
                flags: 0,
                components: [],
              },
            },
          },
        },
      },
    ]) as MessageContextMenuCommandInteraction,
  );
}

function slashWithTarget(canRead: boolean, currentChannelId = channelId) {
  const { guild, channel } = guildWith(targetMessage({ image: targetImage }), canRead);
  const interaction = stubResponses(
    makeChatInput(client, {
      commandName: 'greentext',
      userId: freshUser(),
      options: { message: lookup },
      guildId,
      guild,
    }),
  );
  interaction.channelId = currentChannelId;
  Object.assign(interaction.options, { getAttachment: () => null });
  return { interaction, channel };
}

describe('/greentext', () => {
  it('uses the invoker avatar without bot membership or an image', async () => {
    const interaction = slashOutsideGuild();
    expect(interaction.inCachedGuild()).toBe(false);
    expectGif(await runInteraction(interaction), avatarUrl(interaction.user.id));
    expect(client.channels.fetch).not.toHaveBeenCalled();
  });

  it('prefers a supplied attachment to a supplied link', async () => {
    expectGif(
      await runInteraction(slashOutsideGuild({ image: ownImage, link: linkedImage })),
      ownImage,
    );
  });

  it('uses a supplied image link when there is no attachment', async () => {
    expectGif(await runInteraction(slashOutsideGuild({ link: linkedImage })), linkedImage);
  });

  it('reports a supplied CDN link that does not serve an image', async () => {
    const interaction = slashOutsideGuild({ link: nonImageLink });
    expect(await runInteraction(interaction)).toEqual(errorReply(messages.notImage));
    expect(fetchMedia.mock.calls.map(([url]) => mediaPath(url))).toEqual([nonImageLink]);
  });

  it('refuses a supplied link outside the image allowlist', async () => {
    const interaction = slashOutsideGuild({ link: 'https://example.com/image.png' });
    expect(await runInteraction(interaction)).toEqual(errorReply(messages.notAllowed));
    expect(fetchMedia).not.toHaveBeenCalled();
  });

  it('uses the text and image of a readable linked message', async () => {
    const { interaction, channel } = slashWithTarget(true);
    expectGif(await runInteraction(interaction), targetImage);
    expect(channel.messages.fetch).toHaveBeenCalledWith(targetId);
  });

  it.each([
    {
      reason: 'a message link the invoker cannot read',
      canRead: false,
      currentChannelId: channelId,
    },
    {
      reason: 'a readable message link to a different channel',
      canRead: true,
      currentChannelId: '300000000000000001',
    },
  ])('refuses $reason', async ({ canRead, currentChannelId }) => {
    const { interaction, channel } = slashWithTarget(canRead, currentChannelId);
    expect(await runInteraction(interaction)).toEqual(errorReply(messages.messageNotFound));
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(fetchMedia).not.toHaveBeenCalled();
  });

  it.each(spoilerAttachments)(
    'refuses to download an explicitly supplied spoiler attachment ($metadata)',
    async ({ image, flags }) => {
      expect(await runInteraction(slashOutsideGuild({ image, flags }))).toEqual(
        errorReply(messages.spoiler),
      );
      expect(fetchMedia).not.toHaveBeenCalled();
    },
  );
});

describe('?gt', () => {
  it('uses the invoker avatar without a reply or image', async () => {
    const message = prefix('?gt >be me');
    expectGif(await runPrefix(message), avatarUrl(message.author.id));
  });

  it('uses the reply text and its author avatar without typed text', async () => {
    expectGif(
      await runPrefix(prefix('?gt', { target: targetMessage() })),
      avatarUrl(targetAuthorId),
    );
  });

  it('accepts typed text over an image-only reply target', async () => {
    const target = targetMessage({ image: targetImage, text: '' });
    expectGif(await runPrefix(prefix('?gt >be me', { target })), targetImage);
  });

  it('prefers its own attachment to the reply target image', async () => {
    const target = targetMessage({ image: targetImage });
    expectGif(await runPrefix(prefix('?gt', { image: ownImage, target })), ownImage);
  });

  it('uses an untyped image attachment after a PDF', async () => {
    const message = prefix('?gt >be me');
    message.attachments.set('1', {
      url: 'https://cdn.discordapp.com/attachments/1/6/manual.pdf',
      name: 'manual.pdf',
      contentType: 'application/pdf',
      spoiler: false,
    });
    message.attachments.set('2', {
      url: ownImage,
      name: 'upload.png',
      contentType: null,
      spoiler: false,
    });
    expectGif(await runPrefix(message), ownImage);
  });

  it('accepts a leading image link before the text', async () => {
    expectGif(await runPrefix(prefix(`?gt <${linkedImage}> >be me`)), linkedImage);
  });
});

describe('Greentext message in a botless guild', () => {
  it('uses a visible target attachment', async () => {
    const interaction = menu({ image: targetImage });
    expect(interaction.inCachedGuild()).toBe(false);
    expect(interaction.targetMessage.guildId).toBeNull();
    expectGif(await runInteraction(interaction), targetImage);
    expect(client.channels.fetch).not.toHaveBeenCalled();
  });

  it.each(spoilerAttachments)(
    'uses the target avatar rather than revealing a spoiler attachment ($metadata)',
    async ({ image, flags }) => {
      expectGif(await runInteraction(menu({ image, flags })), avatarUrl(targetAuthorId));
      expect(client.channels.fetch).not.toHaveBeenCalled();
    },
  );

  it('uses the target avatar after an inferred CDN link serves a non-image', async () => {
    const interaction = menu({ text: `look what I found ${nonImageLink}` });
    expectGif(await runInteraction(interaction), nonImageLink, avatarUrl(targetAuthorId));
  });

  it('refuses an image-only message without downloading it', async () => {
    const interaction = menu({ image: targetImage, text: '' });
    expect(await runInteraction(interaction)).toEqual(errorReply(messages.greentextNoText));
    expect(fetchMedia).not.toHaveBeenCalled();
  });
});
