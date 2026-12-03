import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ChannelType,
  ChatInputCommandInteraction,
  ComponentType,
  Events,
  type Guild,
  InteractionContextType,
  InteractionType,
  MessageContextMenuCommandInteraction,
  ModalSubmitInteraction,
  UserContextMenuCommandInteraction,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import {
  captionModalTextId,
  decodeCaptionModalId,
  encodeCaptionModalId,
  type MessageSnapshot,
  messages,
  stashCaptionTarget,
  takeCaptionTarget,
} from '../src/features/imaging/index.js';
import { errorReply } from '../src/features/ui/index.js';
import { testEnv } from './support/env.js';
import { makeGif } from './support/images.js';

// A user-installed command used where the bot is not: in a DM (no guild ID) or in a server the
// bot is not in (a guild ID, but no cached guild or channel, a raw API member, and channel fetches
// that fail with Missing Access). The interactions are real discord.js objects built from raw
// gateway payloads, so `guild`, `inCachedGuild()` and the resolved target message behave exactly
// as they do there; only the responses to Discord are stubbed.

let client: ReturnType<typeof createClient>;
let gif: Buffer;

const applicationId = '600000000000000000';
const foreignGuildId = '700000000000000000';
const foreignChannelId = '710000000000000000';
const dmChannelId = '720000000000000000';
const authorId = '400000000000000040';
const targetId = '1300000000000000000';
const attachmentUrl = 'https://cdn.discordapp.com/attachments/1/2/cat.gif';

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  // Registration normally runs on ready and maps the context menu names to their commands.
  const commands = client.stores.get('commands');
  for (const name of ['avatar', 'bubble', 'caption', 'gif', 'quote']) {
    const command = commands.get(name);
    if (!command?.registerApplicationCommands) throw new Error(`${name} command not loaded`);
    await command.registerApplicationCommands(command.applicationCommandRegistry);
    for (const menu of command.applicationCommandRegistry.contextMenuCommands) {
      commands.aliases.set(menu, command);
    }
  }
  gif = await makeGif({ width: 64, height: 48, frames: 2, delay: 100, loop: 0 });
});

let channelFetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Off-server the bot cannot see the channel: every fetch fails, so nothing may depend on one.
  channelFetch = vi
    .spyOn(client.channels, 'fetch')
    .mockRejectedValue(new Error('Missing Access')) as unknown as ReturnType<typeof vi.fn>;
  vi.spyOn(client.users, 'fetch').mockRejectedValue(new Error('Unknown User'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubFetch() {
  const fetchMock = vi.fn(
    async (_url: unknown) =>
      new Response(new Uint8Array(gif), { headers: { 'content-type': 'image/gif' } }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

type Place = 'dm' | 'foreign';
const places: Place[] = ['dm', 'foreign'];

let nextUser = 0;
/** A fresh user ID per invocation, so cooldowns and the per-user job lock never interfere. */
const freshUserId = () => `5000000000000${String(++nextUser).padStart(5, '0')}`;

function rawUser(id: string) {
  return {
    id,
    username: `user${id.slice(-4)}`,
    discriminator: '0',
    global_name: null,
    avatar: null,
  };
}

function rawMember(id: string) {
  return {
    user: rawUser(id),
    roles: [],
    joined_at: '2024-01-01T00:00:00.000Z',
    permissions: '2248473465835073',
    deaf: false,
    mute: false,
    flags: 0,
  };
}

/** The parts of an interaction payload that depend on where it was used. */
function rawPlace(place: Place, userId: string) {
  const common = {
    application_id: applicationId,
    token: 'interaction-token',
    version: 1,
    locale: 'en-US',
    app_permissions: '0',
    entitlements: [],
    authorizing_integration_owners: { '1': userId },
  };
  if (place === 'dm') {
    return {
      ...common,
      user: rawUser(userId),
      channel: { id: dmChannelId, type: ChannelType.DM },
      context: InteractionContextType.PrivateChannel,
    };
  }
  return {
    ...common,
    guild_id: foreignGuildId,
    member: rawMember(userId),
    channel: { id: foreignChannelId, type: ChannelType.GuildText, guild_id: foreignGuildId },
    context: InteractionContextType.Guild,
  };
}

const channelOf = (place: Place) => (place === 'dm' ? dmChannelId : foreignChannelId);

/** A message as Discord resolves it for a message context menu (no `guild_id`). */
function rawMessage(place: Place, content = 'stay hydrated <@400000000000000041>') {
  return {
    id: targetId,
    channel_id: channelOf(place),
    author: rawUser(authorId),
    content,
    timestamp: '2026-11-21T14:32:00.000Z',
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [rawUser('400000000000000041')],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
    flags: 0,
    components: [],
  };
}

let nextInteraction = 0;
const interactionId = () => `90000000000000${String(++nextInteraction).padStart(4, '0')}`;

/** Replaces the calls to Discord with mocks that track `deferred` and `replied`. */
function stubResponses<T extends object>(interaction: T) {
  const state = interaction as unknown as { deferred: boolean; replied: boolean };
  const mocks = {
    deferReply: vi.fn(async () => {
      state.deferred = true;
    }),
    reply: vi.fn(async (_options: unknown) => {
      state.replied = true;
    }),
    editReply: vi.fn(async (_options: unknown) => undefined),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => undefined),
    showModal: vi.fn(async (_modal: unknown) => undefined),
  };
  Object.assign(interaction, mocks);
  return Object.assign(interaction, { mocks });
}

function chatInput(
  place: Place,
  userId: string,
  name: string,
  options: unknown[] = [],
  resolved?: unknown,
) {
  const raw = {
    ...rawPlace(place, userId),
    id: interactionId(),
    type: InteractionType.ApplicationCommand,
    data: {
      id: '800000000000000001',
      name,
      type: ApplicationCommandType.ChatInput,
      options,
      resolved,
    },
  };
  return stubResponses(
    Reflect.construct(ChatInputCommandInteraction, [client, raw]) as object,
  ) as ChatInputCommandInteraction & ReturnType<typeof stubResponses>;
}

function messageMenu(
  place: Place,
  userId: string,
  name: string,
  content?: string,
  attachments: object[] = [],
) {
  const raw = {
    ...rawPlace(place, userId),
    id: interactionId(),
    type: InteractionType.ApplicationCommand,
    data: {
      id: '800000000000000002',
      name,
      type: ApplicationCommandType.Message,
      target_id: targetId,
      resolved: { messages: { [targetId]: { ...rawMessage(place, content), attachments } } },
    },
  };
  return stubResponses(
    Reflect.construct(MessageContextMenuCommandInteraction, [client, raw]) as object,
  ) as MessageContextMenuCommandInteraction & ReturnType<typeof stubResponses>;
}

function userMenu(place: Place, userId: string, targetUserId: string) {
  const resolved: Record<string, unknown> = { users: { [targetUserId]: rawUser(targetUserId) } };
  if (place === 'foreign') {
    const { user: _user, ...member } = rawMember(targetUserId);
    resolved.members = { [targetUserId]: member };
  }
  const raw = {
    ...rawPlace(place, userId),
    id: interactionId(),
    type: InteractionType.ApplicationCommand,
    data: {
      id: '800000000000000003',
      name: 'Avatar',
      type: ApplicationCommandType.User,
      target_id: targetUserId,
      resolved,
    },
  };
  return stubResponses(
    Reflect.construct(UserContextMenuCommandInteraction, [client, raw]) as object,
  ) as UserContextMenuCommandInteraction & ReturnType<typeof stubResponses>;
}

function captionModal(place: Place, userId: string, text: string, messageId = targetId) {
  const raw = {
    ...rawPlace(place, userId),
    id: interactionId(),
    type: InteractionType.ModalSubmit,
    data: {
      custom_id: encodeCaptionModalId(messageId),
      components: [
        {
          type: ComponentType.Label,
          id: 1,
          component: {
            type: ComponentType.TextInput,
            id: 2,
            custom_id: captionModalTextId,
            value: text,
          },
        },
      ],
    },
  };
  return stubResponses(
    Reflect.construct(ModalSubmitInteraction, [client, raw]) as object,
  ) as ModalSubmitInteraction & ReturnType<typeof stubResponses>;
}

type Stubbed = { mocks: ReturnType<typeof stubResponses>['mocks'] };

/** Emits the interaction and waits for its first answer of any kind. */
async function run(interaction: Stubbed) {
  client.emit(Events.InteractionCreate, interaction as never);
  const { mocks } = interaction;
  await vi.waitFor(
    () =>
      expect(
        mocks.editReply.mock.calls.length +
          mocks.followUp.mock.calls.length +
          mocks.reply.mock.calls.length +
          mocks.showModal.mock.calls.length,
      ).toBeGreaterThan(0),
    { timeout: 10000 },
  );
}

const sentFile = (interaction: Stubbed) =>
  (interaction.mocks.editReply.mock.calls[0]?.[0] as { files?: { name: string }[] } | undefined)
    ?.files?.[0]?.name;

function expectNotFound(interaction: Stubbed) {
  expect(interaction.mocks.followUp).toHaveBeenCalledWith(errorReply(messages.messageNotFound));
  expect(interaction.mocks.deleteReply).toHaveBeenCalled();
  expect(interaction.mocks.editReply).not.toHaveBeenCalled();
}

describe.each(places)('image commands off-server (%s)', (place) => {
  it('builds interactions the way Discord delivers them there', () => {
    const menu = messageMenu(place, freshUserId(), 'Bubble message');
    expect(menu.guild).toBeNull();
    expect(menu.inCachedGuild()).toBe(false);
    expect(menu.channel).toBeNull();
    expect(menu.targetMessage.guildId).toBeNull();
    expect(menu.guildId).toBe(place === 'dm' ? null : foreignGuildId);
    if (place === 'foreign') {
      // a raw API member, not a GuildMember
      expect(typeof (menu.member as { displayAvatarURL?: unknown }).displayAvatarURL).toBe(
        'undefined',
      );
    }
  });

  it('/gif converts an attached image', async () => {
    const fetchMock = stubFetch();
    const attachment = {
      id: '810000000000000001',
      filename: 'cat.gif',
      size: 1000,
      url: attachmentUrl,
      proxy_url: attachmentUrl,
      content_type: 'image/gif',
    };
    const interaction = chatInput(
      place,
      freshUserId(),
      'gif',
      [{ name: 'image', type: ApplicationCommandOptionType.Attachment, value: attachment.id }],
      { attachments: { [attachment.id]: attachment } },
    );
    await run(interaction);

    expect(sentFile(interaction)).toBe('image.gif');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(attachmentUrl);
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it('/avatar sends the caller their own avatar', async () => {
    const fetchMock = stubFetch();
    const userId = freshUserId();
    const interaction = chatInput(place, userId, 'avatar');
    await run(interaction);

    expect(sentFile(interaction)).toBe('avatar.gif');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('cdn.discordapp.com/embed/avatars/');
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it('the Avatar user menu sends the target avatar', async () => {
    stubFetch();
    const interaction = userMenu(place, freshUserId(), '400000000000000042');
    await run(interaction);

    expect(sentFile(interaction)).toBe('avatar.gif');
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it('the Bubble message menu bubbles a text message', async () => {
    const fetchMock = stubFetch();
    const interaction = messageMenu(place, freshUserId(), 'Bubble message');
    await run(interaction);

    expect(interaction.mocks.deferReply).toHaveBeenCalledWith();
    expect(sentFile(interaction)).toBe('bubble.gif');
    // only the author's avatar is downloaded
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it('the Convert to GIF menu converts an attached image', async () => {
    stubFetch();
    const interaction = messageMenu(place, freshUserId(), 'Convert to GIF', '', [
      {
        id: '810000000000000002',
        filename: 'cat.gif',
        size: 1000,
        url: attachmentUrl,
        proxy_url: attachmentUrl,
        content_type: 'image/gif',
      },
    ]);
    await run(interaction);

    expect(sentFile(interaction)).toBe('image.gif');
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it('the Quote message menu quotes a text message', async () => {
    stubFetch();
    const interaction = messageMenu(place, freshUserId(), 'Quote message');
    await run(interaction);

    expect(sentFile(interaction)).toBe('quote.gif');
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it('the Caption message menu, then the modal, captions the message', async () => {
    const fetchMock = stubFetch();
    const userId = freshUserId();
    const menu = messageMenu(place, userId, 'Caption message');
    await run(menu);

    expect(menu.mocks.showModal).toHaveBeenCalledTimes(1);
    expect(menu.mocks.deferReply).not.toHaveBeenCalled();
    const [modal] = menu.mocks.showModal.mock.calls[0] as unknown as [
      { toJSON: () => { custom_id: string } },
    ];
    expect(decodeCaptionModalId(modal.toJSON().custom_id)).toBe(targetId);
    expect(fetchMock).not.toHaveBeenCalled();

    const submit = captionModal(place, userId, 'when it works');
    await run(submit);

    expect(submit.mocks.deferReply).toHaveBeenCalledWith();
    expect(sentFile(submit)).toBe('caption.gif');
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it('another user cannot take the stashed message', async () => {
    stubFetch();
    const owner = freshUserId();
    await run(messageMenu(place, owner, 'Caption message'));

    const stranger = captionModal(place, freshUserId(), 'mine now');
    await run(stranger);
    expectNotFound(stranger);

    // the stranger neither read nor used up the stash
    const submit = captionModal(place, owner, 'still mine');
    await run(submit);
    expect(sentFile(submit)).toBe('caption.gif');
  });

  it('a modal whose stash expired answers that the message is not found', async () => {
    const fetchMock = stubFetch();
    const userId = freshUserId();
    const snapshot = {} as MessageSnapshot;
    stashCaptionTarget(userId, targetId, snapshot, Date.now() - 16 * 60_000);

    const submit = captionModal(place, userId, 'too late');
    await run(submit);
    expectNotFound(submit);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a modal with nothing stashed answers that the message is not found', async () => {
    const fetchMock = stubFetch();
    const submit = captionModal(place, freshUserId(), 'hello');
    await run(submit);
    expectNotFound(submit);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(channelFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['bubble', []],
    ['caption', [{ name: 'text', type: ApplicationCommandOptionType.String, value: 'hi' }]],
    ['quote', []],
  ])('/%s message: cannot reach a message', async (name, extra) => {
    const fetchMock = stubFetch();
    const link = `https://discord.com/channels/${foreignGuildId}/${foreignChannelId}/${targetId}`;
    const interaction = chatInput(place, freshUserId(), name, [
      ...extra,
      { name: 'message', type: ApplicationCommandOptionType.String, value: link },
    ]);
    await run(interaction);

    expectNotFound(interaction);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(channelFetch).not.toHaveBeenCalled();
  });
});

describe('Caption message where the bot is a member but cannot see the channel', () => {
  const guildId = '730000000000000000';
  const channelId = '740000000000000000';
  const unreachable = () => vi.fn(async () => Promise.reject(new Error('Missing Access')));

  afterEach(() => {
    client.guilds.cache.delete(guildId);
  });

  it('stashes the delivered message and opens the modal without fetching', async () => {
    stubFetch();
    const guild = (client.guilds as unknown as { _add: (data: unknown) => Guild })._add({
      id: guildId,
      name: 'cached',
      unavailable: false,
      roles: [],
      channels: [],
    });
    const memberFetch = unreachable();
    const guildChannelFetch = unreachable();
    Object.assign(guild.members, { fetch: memberFetch, fetchMe: unreachable() });
    Object.assign(guild.channels, { fetch: guildChannelFetch });
    const userId = freshUserId();
    const place = {
      guild_id: guildId,
      channel_id: channelId,
      channel: { id: channelId, type: ChannelType.GuildText, guild_id: guildId },
    };

    const raw = {
      ...rawPlace('foreign', userId),
      ...place,
      id: interactionId(),
      type: InteractionType.ApplicationCommand,
      data: {
        id: '800000000000000002',
        name: 'Caption message',
        type: ApplicationCommandType.Message,
        target_id: targetId,
        resolved: {
          messages: { [targetId]: { ...rawMessage('foreign'), channel_id: channelId } },
        },
      },
    };
    const menu = stubResponses(
      Reflect.construct(MessageContextMenuCommandInteraction, [client, raw]) as object,
    ) as MessageContextMenuCommandInteraction & ReturnType<typeof stubResponses>;
    expect(menu.inCachedGuild()).toBe(true);
    expect(menu.targetMessage.guildId).toBeNull();
    await run(menu);

    expect(menu.mocks.showModal).toHaveBeenCalledTimes(1);
    expect(memberFetch).not.toHaveBeenCalled();
    expect(guildChannelFetch).not.toHaveBeenCalled();
    expect(channelFetch).not.toHaveBeenCalled();

    const submit = captionModal('foreign', userId, 'hidden channel');
    await run(submit);
    expect(sentFile(submit)).toBe('caption.gif');
  });
});

describe('message menus', () => {
  it('refuse a target known to be in another guild', async () => {
    const fetchMock = stubFetch();
    const bubble = client.stores.get('commands').get('bubble');
    const interaction = {
      isMessageContextMenuCommand: () => true,
      targetMessage: { guildId: '700000000000000099' },
      guildId: foreignGuildId,
      guild: null,
      user: { id: freshUserId() },
      deferReply: vi.fn(async () => undefined),
      deleteReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
    };
    await bubble?.contextMenuRun?.(interaction as never, {} as never);
    expect(interaction.followUp).toHaveBeenCalledWith(errorReply(messages.messageNotFound));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the caption stash', () => {
  const snapshot = (name: string) => ({ author: { name } }) as MessageSnapshot;
  const messageId = '1300000000000000099';

  it('hands a snapshot back once, to the user who stashed it', () => {
    stashCaptionTarget('s1', messageId, snapshot('a'), 0);
    expect(takeCaptionTarget('s2', messageId, 1)).toBeUndefined();
    expect(takeCaptionTarget('s1', '1300000000000000098', 1)).toBeUndefined();
    expect(takeCaptionTarget('s1', messageId, 1)?.author.name).toBe('a');
    expect(takeCaptionTarget('s1', messageId, 2)).toBeUndefined();
  });

  it('keeps a snapshot for 15 minutes', () => {
    stashCaptionTarget('s3', messageId, snapshot('b'), 1000);
    expect(takeCaptionTarget('s3', messageId, 1000 + 15 * 60_000 - 1)?.author.name).toBe('b');
    stashCaptionTarget('s3', messageId, snapshot('b'), 1000);
    expect(takeCaptionTarget('s3', messageId, 1000 + 15 * 60_000)).toBeUndefined();
  });

  it('replaces an earlier stash of the same message', () => {
    stashCaptionTarget('s4', messageId, snapshot('old'), 0);
    stashCaptionTarget('s4', messageId, snapshot('new'), 1);
    expect(takeCaptionTarget('s4', messageId, 2)?.author.name).toBe('new');
  });

  it("holds at most 5 per user, dropping that user's oldest", () => {
    const ids = [1, 2, 3, 4, 5, 6].map((i) => `130000000000000010${i}`);
    const [first = '', second = '', third = '', ...rest] = ids;
    stashCaptionTarget('bystander', first, snapshot('theirs'), 0);
    for (const id of [first, second, third, ...rest.slice(0, 2)]) {
      stashCaptionTarget('busy', id, snapshot(id), 0);
    }
    // stashing again is not a sixth entry, and moves it to newest
    stashCaptionTarget('busy', first, snapshot(first), 0);
    stashCaptionTarget('busy', rest[2] ?? '', snapshot('sixth'), 0);

    expect(takeCaptionTarget('busy', second, 1)).toBeUndefined();
    for (const id of [first, third, ...rest]) {
      expect(takeCaptionTarget('busy', id, 1)).toBeDefined();
    }
    expect(takeCaptionTarget('bystander', first, 1)?.author.name).toBe('theirs');
  });

  it('holds at most 500, dropping the oldest', () => {
    const now = Date.now();
    stashCaptionTarget('refreshed', messageId, snapshot('second'), now);
    stashCaptionTarget('oldest', messageId, snapshot('first'), now);
    // stashing again moves it behind `oldest`
    stashCaptionTarget('refreshed', messageId, snapshot('second'), now);
    for (let i = 0; i < 499; i++) {
      stashCaptionTarget(`filler${i}`, messageId, snapshot('filler'), now);
    }
    expect(takeCaptionTarget('oldest', messageId, now)).toBeUndefined();
    expect(takeCaptionTarget('refreshed', messageId, now)?.author.name).toBe('second');
    expect(takeCaptionTarget('filler0', messageId, now)?.author.name).toBe('filler');
  });
});
