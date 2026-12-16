import { container } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type AttachmentBuilder,
  Collection,
  Events,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { createAiChatDeps } from '../src/features/ai-chat/deps.js';
import { setAiChatEnabled } from '../src/features/ai-chat/index.js';
import {
  effectNames,
  effectUsage,
  effectValueUsage,
  isEffectName,
  messages,
  parseEffectArgs,
  parsePipeArgs,
  pipeStepUsage,
  pipeUsage,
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
  // Registration normally runs on ready and maps the context menu name to the command.
  const commands = client.stores.get('commands');
  const petpet = commands.get('petpet');
  if (!petpet?.registerApplicationCommands) throw new Error('petpet command not loaded');
  await petpet.registerApplicationCommands(petpet.applicationCommandRegistry);
  for (const name of petpet.applicationCommandRegistry.contextMenuCommands) {
    commands.aliases.set(name, petpet);
  }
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
    toString: () => `<@${id}>`,
    displayAvatarURL: () => `${cdn}/avatars/${id}/a.png`,
  };
}

function prefixMessage(content: string, authorId: string, withAttachment = true) {
  return {
    id: 'm1',
    content,
    createdTimestamp: 1000,
    author: user(authorId),
    member: null,
    webhookId: null,
    system: false,
    attachments: new Collection(withAttachment ? [['1', attachment]] : []),
    reference: null,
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
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled(), { timeout: 5000 });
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

function interaction(commandName: string, userId: string, extra: object = {}) {
  const base = makeChatInput(client, { commandName, userId });
  return Object.assign(base, {
    user: user(userId),
    options: { ...base.options, getAttachment: () => null },
    deferReply: vi.fn(async () => {
      base.deferred = true;
    }),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => undefined),
    ...extra,
  });
}

describe('effect command', () => {
  it('every effect name is a prefix alias of /effect and of no other command', () => {
    const commands = client.stores.get('commands');
    expect(commands.get('effect')?.aliases).toEqual([...effectNames]);
    for (const command of commands.values()) {
      if (command.name === 'effect') continue;
      for (const word of [command.name, ...command.aliases]) {
        expect(isEffectName(word.toLowerCase()), `${command.name}: ${word}`).toBe(false);
      }
    }
  });

  it('an effect alias picks the effect', async () => {
    const fetchMock = stubFetch();
    const meta = await sentGif(await replyOf(prefixMessage('?spin', 'e1')), 'spin.gif');
    expect(meta.pages).toBe(20);
    expect(fetchedUrl(fetchMock)).toBe(attachment.url);
  });

  it('?effect takes the effect name as its first word', async () => {
    stubFetch();
    const reply = await replyOf(prefixMessage('?effect DEEPFRY', 'e2'));
    expect((await sentGif(reply, 'deepfry.gif')).format).toBe('gif');
  });

  it('an unknown or missing effect shows the usage without fetching', async () => {
    const fetchMock = stubFetch();
    for (const content of ['?effect sparkle', '?effect', '?deepfry jpeg']) {
      const message = prefixMessage(content, `u-${content}`);
      expect(cardText((await replyOf(message)) as never)).toBe(effectUsage('?'));
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a value follows the effect name: ?tint blue and ?effect tint #hex recolour the image', async () => {
    for (const content of ['?tint blue', '?effect TINT #1e88e5', '?tint']) {
      stubFetch();
      const reply = (await replyOf(prefixMessage(content, `t-${content}`))) as {
        files: AttachmentBuilder[];
      };
      expect((await sentGif(reply, 'tint.gif')).format).toBe('gif');
      const gif = reply.files[0]?.attachment as Buffer;
      const { data } = await sharp(gif).raw().toBuffer({ resolveWithObject: true });
      // The source is red; blue wins only with the blue tint, and the default tint is red.
      const [r = 0, , b = 0] = data;
      expect(b > r, content).toBe(content !== '?tint');
      vi.unstubAllGlobals();
    }
  });

  it('a bad value names the accepted values without fetching', async () => {
    const fetchMock = stubFetch();
    const reply = await replyOf(prefixMessage('?tint purpleish', 'tv'));
    const parsed = parseEffectArgs('purpleish', 'tint');
    if (!('error' in parsed) || parsed.error !== 'value') throw new Error('expected a value error');
    expect(cardText(reply as never)).toBe(effectValueUsage('?', 'tint', parsed.message));
    expect(cardText(reply as never)).toContain('#ff8800');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a timing effect on a still image explains that it needs a GIF', async () => {
    stubFetch();
    const reply = await replyOf(prefixMessage('?reverse', 'e4'));
    expect(cardText(reply as never)).toContain(messages.notAnimated);
  });
});

describe('/effect', () => {
  function slash(options: Record<string, unknown>, userId: string) {
    const base = interaction('effect', userId);
    return Object.assign(base, {
      options: {
        ...base.options,
        getString: (name: string) => (options[name] as string | undefined) ?? null,
      },
    });
  }

  function autocomplete(focused: string, typed: string, options: Record<string, string> = {}) {
    const respond = vi.fn(async (_choices: unknown) => undefined);
    // A DM through the user app: no guild at all.
    client.emit(Events.InteractionCreate, {
      isAutocomplete: () => true,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isMessageComponent: () => false,
      isModalSubmit: () => false,
      commandName: 'effect',
      commandId: '1',
      client,
      guildId: null,
      guild: null,
      channel: null,
      user: { id: 'ac' },
      options: {
        getFocused: (full?: boolean) => (full ? { name: focused, value: typed } : typed),
        getString: (name: string) => options[name] ?? null,
      },
      respond,
    } as never);
    return respond;
  }

  async function choicesOf(respond: ReturnType<typeof autocomplete>) {
    await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(1), { timeout: 3000 });
    return respond.mock.calls[0]?.[0] as { name: string; value: string }[];
  }

  it('registers effect and value as autocomplete options, not choices', async () => {
    const command = client.stores.get('commands').get('effect');
    let json:
      | { options: { name: string; autocomplete?: boolean; choices?: unknown }[] }
      | undefined;
    command?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (b: SlashCommandBuilder) => SlashCommandBuilder) => {
        json = build(new SlashCommandBuilder()).toJSON() as never;
      },
    } as never);
    const option = (name: string) => json?.options.find((o) => o.name === name);
    expect(option('effect')).toMatchObject({ autocomplete: true, required: true });
    expect(option('effect')?.choices).toBeUndefined();
    expect(option('value')).toMatchObject({ autocomplete: true });
  });

  it('autocompletes effects anywhere, the bot not needed', async () => {
    const choices = await choicesOf(autocomplete('effect', 'dee'));
    expect(choices[0]).toEqual({ name: 'Deep fry · Filter', value: 'deepfry' });
  });

  it("autocompletes the chosen effect's values, and none for an effect without one", async () => {
    const colours = await choicesOf(autocomplete('value', 'bl', { effect: 'tint' }));
    expect(colours.map((c) => c.value)).toEqual(['blue', 'blurple']);
    expect(await choicesOf(autocomplete('value', '', { effect: 'deepfry' }))).toEqual([]);
  });

  it('refuses an unknown effect or a bad value privately, before doing any work', async () => {
    const fetchMock = stubFetch();
    const cases: [Record<string, unknown>, string][] = [
      [{ effect: 'sparkle' }, 'There is no effect called `sparkle`'],
      [{ effect: 'tint', value: 'reddish' }, '`reddish` is not a colour'],
      [{ effect: 'deepfry', value: 'red' }, 'Deep fry takes no value'],
    ];
    for (const [options, text] of cases) {
      const run = slash({ ...options, url: attachment.url }, `bad-${text}`);
      client.emit(Events.InteractionCreate, run as never);
      await vi.waitFor(() => expect(run.reply).toHaveBeenCalled(), { timeout: 3000 });
      const reply = (run.reply.mock.calls as unknown[][])[0]?.[0] as { flags: number };
      expect(cardText(reply as never)).toContain(text);
      expect(reply.flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
      expect(run.deferReply).not.toHaveBeenCalled();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('applies the effect with its value, both typed as the suggestions show them', async () => {
    stubFetch();
    const options = { effect: 'Tint · Colour', value: 'BLUE · #1e88e5', url: attachment.url };
    const run = slash(options, 'tint-slash');
    client.emit(Events.InteractionCreate, run as never);
    await vi.waitFor(() => expect(run.editReply).toHaveBeenCalled(), { timeout: 5000 });
    const reply = run.editReply.mock.calls[0]?.[0] as { files: AttachmentBuilder[] };
    expect((await sentGif(reply, 'tint.gif')).format).toBe('gif');
    const { data } = await sharp(reply.files[0]?.attachment as Buffer)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect((data[2] ?? 0) > (data[0] ?? 0)).toBe(true);
  });
});

describe('pipe command', () => {
  function slash(effects: string, userId: string, extra: Record<string, unknown> = {}) {
    const base = interaction('pipe', userId);
    const options: Record<string, unknown> = { effects, url: attachment.url, ...extra };
    return Object.assign(base, {
      options: {
        ...base.options,
        getString: (name: string) => (options[name] as string | undefined) ?? null,
      },
    });
  }

  function autocomplete(typed: string) {
    const respond = vi.fn(async (_choices: unknown) => undefined);
    // A DM through the user app: no guild at all.
    client.emit(Events.InteractionCreate, {
      isAutocomplete: () => true,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isMessageComponent: () => false,
      isModalSubmit: () => false,
      commandName: 'pipe',
      commandId: '1',
      client,
      guildId: null,
      guild: null,
      channel: null,
      user: { id: 'pa' },
      options: {
        getFocused: (full?: boolean) => (full ? { name: 'effects', value: typed } : typed),
        getString: () => null,
      },
      respond,
    } as never);
    return respond;
  }

  it('?pipe and ?chain run the effects in turn on one image', async () => {
    for (const [content, pages] of [
      ['?pipe spin > speed', 20],
      // The test image is one colour, so a swirl would encode as one frame: spin moves it.
      ['?chain DEEPFRY | tint blue, spin', 20],
    ] as const) {
      stubFetch();
      const reply = await replyOf(prefixMessage(content, `pipe-${content}`));
      expect((await sentGif(reply, 'pipe.gif')).pages, content).toBe(pages);
      vi.unstubAllGlobals();
    }
  });

  it('a bad step names itself, and an empty pipe shows the usage, without fetching', async () => {
    const fetchMock = stubFetch();
    const bad = await replyOf(prefixMessage('?pipe deepfry > swirl 11', 'pipe-bad'));
    const parsed = parsePipeArgs('deepfry > swirl 11');
    if (!('error' in parsed) || parsed.error !== 'step') throw new Error('expected a step error');
    expect(cardText(bad as never)).toBe(pipeStepUsage('?', parsed.message));
    expect(cardText(bad as never)).toMatch(/^Step 2 \(`swirl`\): /);
    const empty = await replyOf(prefixMessage('?pipe >', 'pipe-empty'));
    expect(cardText(empty as never)).toBe(pipeUsage('?'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a step that needs a GIF before anything moves says which, and how to fix it', async () => {
    stubFetch();
    const reply = await replyOf(prefixMessage('?pipe speed > spin', 'pipe-still'));
    expect(cardText(reply as never)).toContain(`Step 1 (\`speed\`): ${messages.notAnimated}`);
    expect(cardText(reply as never)).toContain('`spin`');
  });

  it('registers effects as a required autocomplete text option', async () => {
    const command = client.stores.get('commands').get('pipe');
    let json:
      | { options: { name: string; autocomplete?: boolean; max_length?: number }[] }
      | undefined;
    command?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (b: SlashCommandBuilder) => SlashCommandBuilder) => {
        json = build(new SlashCommandBuilder()).toJSON() as never;
      },
    } as never);
    expect(json?.options.map((o) => o.name)).toEqual(['effects', 'image', 'url', 'user']);
    expect(json?.options[0]).toMatchObject({ autocomplete: true, required: true, max_length: 200 });
  });

  it('/pipe applies the pipe as typed, labels and all', async () => {
    stubFetch();
    const run = slash('Spin > SPEED UP', 'pipe-slash');
    client.emit(Events.InteractionCreate, run as never);
    await vi.waitFor(() => expect(run.editReply).toHaveBeenCalled(), { timeout: 5000 });
    const meta = await sentGif(run.editReply.mock.calls[0]?.[0], 'pipe.gif');
    expect(meta.pages).toBe(20);
  });

  it('/pipe refuses a bad step privately, before doing any work', async () => {
    const fetchMock = stubFetch();
    const run = slash('deepfry > sparkle', 'pipe-slash-bad');
    client.emit(Events.InteractionCreate, run as never);
    await vi.waitFor(() => expect(run.reply).toHaveBeenCalled(), { timeout: 3000 });
    const reply = (run.reply.mock.calls as unknown[][])[0]?.[0] as { flags: number };
    expect(cardText(reply as never)).toContain('Step 2: there is no effect called `sparkle`');
    expect(reply.flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(run.deferReply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('autocompletes the last step anywhere, keeping the steps before it', async () => {
    const respond = autocomplete('deepfry > swi');
    await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const choices = respond.mock.calls[0]?.[0] as { name: string; value: string }[];
    expect(choices[0]).toEqual({ name: 'deepfry > swirl', value: 'deepfry > swirl' });
  });
});

describe('petpet command', () => {
  it('/petpet with nothing given pets the invoker', async () => {
    const fetchMock = stubFetch();
    const slash = interaction('petpet', 'p1');
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 5000 });
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/p1/a.png`);
    const meta = await sentGif(slash.editReply.mock.calls[0]?.[0], 'petpet.gif');
    expect([meta.width, meta.pages]).toEqual([256, 5]);
  });

  it('?pet with no source pets the author', async () => {
    const fetchMock = stubFetch();
    const reply = await replyOf(prefixMessage('?pet', 'p2', false));
    expect((await sentGif(reply, 'petpet.gif')).pages).toBe(5);
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/p2/a.png`);
  });

  it('the Pet user menu pets the target', async () => {
    const fetchMock = stubFetch();
    const menu = interaction('Pet', 'p3', {
      isChatInputCommand: () => false,
      isContextMenuCommand: () => true,
      isUserContextMenuCommand: () => true,
      isMessageContextMenuCommand: () => false,
      commandType: ApplicationCommandType.User,
      targetUser: user('p4'),
      targetMember: null,
    });
    client.emit(Events.InteractionCreate, menu as never);
    await vi.waitFor(() => expect(menu.editReply).toHaveBeenCalled(), { timeout: 5000 });
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/p4/a.png`);
    expect((await sentGif(menu.editReply.mock.calls[0]?.[0], 'petpet.gif')).pages).toBe(5);
  });
});

describe('hand command', () => {
  it('/hand pats the invoker with the cartoon hand', async () => {
    const fetchMock = stubFetch();
    const slash = interaction('hand', 'h1');
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 5000 });
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/h1/a.png`);
    const meta = await sentGif(slash.editReply.mock.calls[0]?.[0], 'hand.gif');
    expect([meta.width, meta.pages]).toEqual([256, 10]);
  });

  it('?hand with no source pats the author', async () => {
    const fetchMock = stubFetch();
    const reply = await replyOf(prefixMessage('?hand', 'h2', false));
    expect((await sentGif(reply, 'hand.gif')).pages).toBe(10);
    expect(fetchedUrl(fetchMock)).toBe(`${cdn}/avatars/h2/a.png`);
  });

  it('registers no user menu of its own', async () => {
    const hand = client.stores.get('commands').get('hand');
    if (!hand?.registerApplicationCommands) throw new Error('hand command not loaded');
    await hand.registerApplicationCommands(hand.applicationCommandRegistry);
    expect(hand.applicationCommandRegistry.chatInputCommands.size).toBe(1);
    expect(hand.aliases).toEqual([]);
    expect(hand.applicationCommandRegistry.contextMenuCommands.size).toBe(0);
  });
});

describe('mentions are left to AI chat when it answers them', () => {
  const botId = '123456789012345678';

  async function mentionPet(aiChatOn: boolean) {
    const fetchMock = stubFetch();
    const previous = { id: client.id, aiChat: container.aiChat, db: container.db };
    client.id = botId;
    container.db = openDatabase(':memory:');
    container.aiChat = aiChatOn ? ({} as never) : undefined;
    if (aiChatOn) setAiChatEnabled(container.db, '2', true, 1);
    try {
      const petpet = client.stores.get('commands').get('petpet');
      if (!petpet?.messageRun) throw new Error('petpet command not loaded');
      const run = vi.spyOn(petpet, 'messageRun');
      const message = prefixMessage(`<@${botId}> pet names for a dog?`, `m-${aiChatOn}`, false);
      client.emit(Events.MessageCreate, message as never);
      await vi.waitFor(() => expect(run).toHaveBeenCalled(), { timeout: 5000 });
      await run.mock.results[0]?.value;
      return { message, fetchMock };
    } finally {
      client.id = previous.id;
      container.aiChat = previous.aiChat;
      container.db = previous.db;
    }
  }

  it('an image command invoked by mention stands aside where AI chat answers', async () => {
    const { message, fetchMock } = await mentionPet(true);
    expect(message.reply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('where AI chat is off the command still runs, so the mention gets a reply', async () => {
    const { message } = await mentionPet(false);
    expect(message.reply).toHaveBeenCalledTimes(1);
  });

  it("AI chat's deps keep image commands as commands but let them yield a mention", () => {
    const deps = createAiChatDeps(
      { ...container, aiChat: {} as never, client, stores: client.stores } as never,
      botId,
    );
    if (!deps?.yieldsMention) throw new Error('no deps');
    for (const word of ['pet', 'petpet', 'meme', 'motivate', 'reverse', 'slow', 'caption']) {
      expect(deps.isCommand(word), word).toBe(true);
      expect(deps.yieldsMention(word), word).toBe(true);
    }
    expect(deps.isCommand('help')).toBe(true);
    expect(deps.yieldsMention('help')).toBe(false);
    expect(deps.yieldsMention('gamba')).toBe(false);
  });
});
