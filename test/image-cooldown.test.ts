import { type Command, container } from '@sapphire/framework';
import { Collection, Events } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  forgetImageRefunds,
  gifUsage,
  ImageJobs,
  imageCooldown,
  keepImageCooldown,
  limits,
  messages,
  produceImage,
} from '../src/features/imaging/index.js';
import { errorReply } from '../src/features/ui/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makePng } from './support/images.js';
import { makeChatInput } from './support/interaction.js';

// The image cooldown counts image jobs, not attempts: a run that started no job (a usage or
// validation error, a refused job) gives the user's cooldown back, and one that did keeps it.

let client: ReturnType<typeof createClient>;
let png: Buffer;
const attachment = {
  url: 'https://cdn.discordapp.com/attachments/1/2/cat.png',
  contentType: 'image/png',
};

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

function stubFetch(input: Buffer = png) {
  const fetchMock = vi.fn(async (_url: URL) => new Response(new Uint8Array(input)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function slash(
  commandName: string,
  userId: string,
  options: { image?: typeof attachment; url?: string; effect?: string } = {},
) {
  const base = makeChatInput(client, { commandName, userId, options });
  return Object.assign(base, {
    options: { ...base.options, getAttachment: () => options.image ?? null },
    deferReply: vi.fn(async () => {
      base.deferred = true;
    }),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => undefined),
  });
}

async function runSlash(interaction: ReturnType<typeof slash>) {
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(
    () =>
      expect(
        interaction.reply.mock.calls.length +
          interaction.followUp.mock.calls.length +
          interaction.editReply.mock.calls.length,
      ).toBeGreaterThan(0),
    { timeout: 10_000 },
  );
}

function prefixMessage(content: string, userId: string, withAttachment = false) {
  return {
    id: 'm1',
    content,
    createdTimestamp: 1000,
    author: { bot: false, id: userId, toString: () => `<@${userId}>` },
    webhookId: null,
    system: false,
    attachments: new Collection(withAttachment ? [['1', attachment]] : []),
    reference: null,
    mentions: {
      users: new Collection(),
      members: new Collection(),
      roles: new Collection(),
      channels: new Collection(),
    },
    member: null,
    channelId: '3',
    guildId: '2',
    inGuild: () => true,
    guild: { id: '2', members: { me: { id: '9' }, fetchMe: async () => ({ id: '9' }) } },
    channel: {
      id: '3',
      type: 0,
      isDMBased: () => false,
      isThread: () => false,
      isSendable: () => true,
      sendTyping: vi.fn(async () => undefined),
      permissionsFor: () => ({ has: () => true }),
    },
    client,
    reply: vi.fn(async (_options: unknown) => ({})),
  };
}

async function runPrefix(message: ReturnType<typeof prefixMessage>) {
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled(), { timeout: 10_000 });
  return message.reply.mock.calls[0]?.[0];
}

const cooldownText = /cooldown/i;

describe('image cooldown: prefix commands', () => {
  it('lets a corrected retry through right after a usage error', async () => {
    stubFetch();
    const wrong = await runPrefix(prefixMessage('?deepfry', 'c1'));
    expect(wrong).not.toHaveProperty('files');
    expect(cardText(wrong)).not.toMatch(cooldownText);

    const retry = await runPrefix(prefixMessage('?deepfry', 'c1', true));
    expect(retry).toHaveProperty('files');
  });

  it('lets a retry through after a refused argument', async () => {
    stubFetch();
    const wrong = await runPrefix(prefixMessage('?gif banana', 'c2'));
    expect(cardText(wrong)).toBe(gifUsage('?'));

    expect(await runPrefix(prefixMessage('?gif', 'c2', true))).toHaveProperty('files');
  });

  it('lets a template retry through after its usage', async () => {
    stubFetch();
    const wrong = await runPrefix(prefixMessage('?frame', 'c3'));
    expect(wrong).not.toHaveProperty('files');
    expect(cardText(wrong)).not.toMatch(cooldownText);

    expect(await runPrefix(prefixMessage('?frame polaroid', 'c3', true))).toHaveProperty('files');
  });

  it('still limits two image jobs inside the window', async () => {
    stubFetch();
    expect(await runPrefix(prefixMessage('?gif', 'c4', true))).toHaveProperty('files');

    const second = await runPrefix(prefixMessage('?gif', 'c4', true));
    expect(second).not.toHaveProperty('files');
    expect(cardText(second)).toMatch(cooldownText);
  });

  it('keeps the cooldown of a job that started and failed', async () => {
    stubFetch(Buffer.from('this is not an image'));
    const failed = await runPrefix(prefixMessage('?gif', 'c5', true));
    expect(failed).not.toHaveProperty('files');
    expect(cardText(failed)).not.toMatch(cooldownText);

    stubFetch();
    expect(cardText(await runPrefix(prefixMessage('?gif', 'c5', true)))).toMatch(cooldownText);
  });

  it('keeps the cooldown of `?act stats`, which makes no image', async () => {
    container.db = openDatabase(':memory:');
    const stats = () => {
      const message = prefixMessage('?act stats <@400000000000000001>', 'c6');
      Object.assign(message, {
        guild: {
          ...message.guild,
          members: {
            ...message.guild.members,
            fetch: async (id: string) => ({
              id,
              displayName: `member ${id}`,
              user: { id, username: id, globalName: null, displayAvatarURL: () => attachment.url },
              displayAvatarURL: () => attachment.url,
            }),
          },
        },
      });
      return message;
    };
    expect(cardText(await runPrefix(stats()))).not.toMatch(cooldownText);
    expect(cardText(await runPrefix(stats()))).toMatch(cooldownText);
  });
});

describe('image cooldown: slash commands', () => {
  it('lets a retry through after an option that is refused before the image', async () => {
    stubFetch();
    const wrong = slash('effect', 's1', { effect: 'no-such-effect', image: attachment });
    await runSlash(wrong);
    expect(wrong.reply).toHaveBeenCalledOnce();
    expect(wrong.deferReply).not.toHaveBeenCalled();

    const retry = slash('effect', 's1', { effect: 'deepfry', image: attachment });
    await runSlash(retry);
    expect(retry.editReply).toHaveBeenCalledOnce();
  });

  it('lets a retry through after no source was given', async () => {
    stubFetch();
    const wrong = slash('gif', 's2');
    await runSlash(wrong);
    expect(wrong.followUp).toHaveBeenCalledOnce();
    expect(wrong.editReply).not.toHaveBeenCalled();

    const retry = slash('gif', 's2', { image: attachment });
    await runSlash(retry);
    expect(retry.editReply).toHaveBeenCalledOnce();
  });

  it('lets a retry through after a link outside the allowlist', async () => {
    stubFetch();
    const wrong = slash('gif', 's3', { url: 'https://example.com/cat.png' });
    await runSlash(wrong);
    expect(wrong.followUp).toHaveBeenCalledWith(errorReply(messages.notAllowed));

    const retry = slash('gif', 's3', { image: attachment });
    await runSlash(retry);
    expect(retry.editReply).toHaveBeenCalledOnce();
  });

  it('still limits two image jobs inside the window', async () => {
    stubFetch();
    const first = slash('gif', 's4', { image: attachment });
    await runSlash(first);
    expect(first.editReply).toHaveBeenCalledOnce();

    const second = slash('gif', 's4', { image: attachment });
    await runSlash(second);
    expect(second.editReply).not.toHaveBeenCalled();
    expect(second.deferReply).not.toHaveBeenCalled();
    const [denied] = second.reply.mock.calls[0] as unknown as [unknown];
    expect(cardText(denied)).toMatch(cooldownText);
  });
});

describe('imageCooldown', () => {
  const userId = 'k1';
  let command: Command;
  let bucket: Map<string, { expires: number }>;

  beforeAll(() => {
    command = client.stores.get('commands').get('gif') as Command;
  });

  /** Takes the user's cooldown as Sapphire's precondition does before a run. */
  function take() {
    const cooldown = client.stores.get('preconditions').get('Cooldown') as unknown as {
      getManager: (
        command: Command,
        context: { delay: number; limit: number },
      ) => Map<string, { expires: number }> & {
        acquire: (id: string) => { limited: boolean; consume: () => void };
      };
    };
    const manager = cooldown.getManager(command, { delay: limits.cooldownMs, limit: 1 });
    const limit = manager.acquire(userId);
    if (!limit.limited) limit.consume();
    bucket = manager;
    return manager.acquire(userId).limited;
  }

  beforeEach(() => {
    take();
    bucket.delete(userId);
    forgetImageRefunds();
  });

  it('keeps it for a second run in a row that made no image', async () => {
    take();
    await imageCooldown(command, userId, async () => undefined);
    expect(bucket.has(userId)).toBe(false);
    expect(take()).toBe(true);
    await imageCooldown(command, userId, async () => undefined);
    expect(bucket.has(userId)).toBe(true);
  });

  it('hands the cooldown back when the run made no image', async () => {
    expect(take()).toBe(true);
    await imageCooldown(command, userId, async () => undefined);
    expect(bucket.has(userId)).toBe(false);
  });

  it('hands it back when the run throws', async () => {
    take();
    await expect(
      imageCooldown(command, userId, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(bucket.has(userId)).toBe(false);
  });

  it('keeps it once a job starts, even a job that fails', async () => {
    take();
    const jobs = new ImageJobs();
    const fetch = async () => new Response(new Uint8Array(Buffer.from('not an image')));
    const result = await imageCooldown(command, userId, () =>
      produceImage({ attachment: { ...attachment, spoiler: false } }, { kind: 'gif' }, userId, {
        jobs,
        fetch,
      }),
    );
    expect(result).toHaveProperty('error');
    expect(bucket.has(userId)).toBe(true);
  });

  it('hands it back when the job is refused before it starts', async () => {
    take();
    const jobs = new ImageJobs();
    let release = () => {};
    const held = jobs.run(userId, () => new Promise<void>((resolve) => (release = resolve)));
    const result = await imageCooldown(command, userId, () =>
      produceImage({ attachment: { ...attachment, spoiler: false } }, { kind: 'gif' }, userId, {
        jobs,
      }),
    );
    expect(result).toEqual({ error: messages.busyUser });
    expect(bucket.has(userId)).toBe(false);
    release();
    await held;
  });

  it('keeps it for a queued job that starts from another run', async () => {
    take();
    const jobs = new ImageJobs({ concurrency: 1 });
    let release = () => {};
    const held = jobs.run('someone-else', () => new Promise<void>((r) => (release = r)));
    const fetch = async () => new Response(new Uint8Array(png));
    const run = imageCooldown(command, userId, () =>
      produceImage({ attachment: { ...attachment, spoiler: false } }, { kind: 'gif' }, userId, {
        jobs,
        fetch,
      }),
    );
    expect(jobs.queued).toBe(1);
    release();
    await held;
    expect(await run).toHaveProperty('file');
    expect(bucket.has(userId)).toBe(true);
  });

  it('keeps it when the run asks to', async () => {
    take();
    await imageCooldown(command, userId, async () => keepImageCooldown());
    expect(bucket.has(userId)).toBe(true);
  });

  it('leaves a cooldown taken by a later run alone', async () => {
    take();
    await imageCooldown(command, userId, async () => {
      // This run outlasted its cooldown, and the next run took a new one.
      const entry = bucket.get(userId);
      if (entry) entry.expires += limits.cooldownMs;
    });
    expect(bucket.has(userId)).toBe(true);
  });

  it('does nothing outside a run', () => {
    expect(() => keepImageCooldown()).not.toThrow();
  });
});
