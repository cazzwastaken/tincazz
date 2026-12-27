import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { eq } from 'drizzle-orm';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db/index.js';
import { aiChatTurns } from '../src/db/schema.js';
import {
  type AiChatDeps,
  addAiChatChannel,
  aiChat,
  createLimits,
  explainMessage,
  menuReplies,
  parseMessageRef,
  recordTurn,
  replies,
  setAiChatBypassRole,
  setAiChatChannelContext,
  setAiChatEnabled,
} from '../src/features/ai-chat/index.js';
import { setHoneypot } from '../src/features/honeypot/index.js';
import { testDatabase } from './support/db.js';

vi.mock('../src/features/logs/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/features/logs/send.js')>()),
  logMod: vi.fn(async () => true),
}));

const completion = (content: string) =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

let db: Db;
let fetchMock: ReturnType<typeof vi.fn>;

function deps(overrides: Partial<AiChatDeps['runtime']> = {}): AiChatDeps {
  return {
    db,
    botId: 'bot',
    isCommand: () => false,
    logger: { warn: vi.fn(), error: vi.fn() },
    runtime: {
      apiKey: 'k',
      model: 'm',
      capPico: 1e12,
      fetch: fetchMock as unknown as typeof fetch,
      limits: createLimits(10_000, 20),
      retryDelayMs: 0,
      ...overrides,
    },
  };
}

function interaction(target: Record<string, unknown> = {}) {
  const message = {
    id: 't1',
    content: 'hola mundo',
    embeds: [],
    author: { id: '9', username: 'pedro' },
    member: { displayName: 'Pedro' },
    ...target,
  };
  return {
    id: 'i1',
    guildId: '2',
    createdTimestamp: 1_700_000_000_000,
    user: { id: '1', username: 'asker', displayName: 'Asker' },
    member: { displayName: 'Asker' },
    guild: { name: 'Hacking', members: { me: { id: 'bot' } } },
    channel: {
      id: '3',
      name: 'general',
      isThread: () => false,
      messages: { fetch: vi.fn(async (_id: unknown): Promise<unknown> => message) },
    },
    memberPermissions: new PermissionsBitField(PermissionsBitField.All),
    appPermissions: new PermissionsBitField(PermissionsBitField.All),
    reply: vi.fn(async (_options: unknown) => ({})),
    deferReply: vi.fn(async () => undefined),
    editReply: vi.fn(async (_options: unknown) => ({ id: 'r1' })),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => ({})),
  };
}

/** The JSON body of the first provider call. */
const sentBody = () =>
  JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body));

const run = (i: ReturnType<typeof interaction>, d = deps()) => explainMessage(i as never, d, 't1');

beforeEach(() => {
  db = testDatabase();
  fetchMock = vi.fn(async () => completion('It means "hello world" in Spanish.'));
  setAiChatEnabled(db, '2', true, 1);
});

describe('/explain', () => {
  it('defers, asks about the message and posts the answer through the interaction', async () => {
    const i = interaction();
    await run(i);
    expect(i.deferReply).toHaveBeenCalled();
    expect(i.editReply).toHaveBeenCalledTimes(1);
    const sent = i.editReply.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent.content).toBe('It means "hello world" in Spanish.');
    // An edit changes only what it names, so the other parts are reset.
    expect(sent.embeds).toEqual([]);
    expect(sent.files).toEqual([]);
    expect(sent.attachments).toEqual([]);
    // A plain answer keeps link previews off, through the interaction edit too.
    expect(sent.flags).toBe(MessageFlags.SuppressEmbeds);
    const body = sentBody();
    const user = body.messages.at(-1).content as string;
    expect(user).toContain('hola mundo');
    expect(user).toContain('written by Pedro');
    expect(user).toContain(aiChat.menu.question);
    expect(i.followUp).not.toHaveBeenCalled();
  });

  it('remembers the answer, so a reply to it continues the conversation', async () => {
    await run(interaction());
    const row = db.select().from(aiChatTurns).where(eq(aiChatTurns.replyId, 'r1')).get();
    expect(row?.question).toContain(aiChat.menu.question);
    expect(row?.question).toContain('hola mundo');
    expect(row?.userId).toBe('1');
  });

  it('keeps more of the message than a reply-mention does', async () => {
    const long = `${'a'.repeat(aiChat.quoted.maxChars)}END`;
    await run(interaction({ content: long }));
    const body = sentBody();
    expect(body.messages.at(-1).content).toContain('END');
  });

  it('uses the conversation when the message is one of its own remembered answers', async () => {
    recordTurn(
      db,
      {
        replyId: 't1',
        guildId: '2',
        channelId: '3',
        userId: '1',
        parentId: null,
        question: 'what is a pointer?',
        answer: 'An address.',
      },
      1_700_000_000_000,
    );
    await run(interaction());
    const body = sentBody();
    expect(JSON.stringify(body.messages)).toContain('An address.');
  });

  it('says privately, without deferring, when AI chat is off here or the bot has no key', async () => {
    setAiChatEnabled(db, '2', false, 2);
    const off = interaction();
    await run(off);
    expect(off.deferReply).not.toHaveBeenCalled();
    expect(off.reply).toHaveBeenCalledWith({
      content: menuReplies.off,
      flags: MessageFlags.Ephemeral,
    });
    const nokey = interaction();
    await explainMessage(nokey as never, undefined, 't1');
    expect(nokey.reply).toHaveBeenCalledWith({
      content: menuReplies.unavailable,
      flags: MessageFlags.Ephemeral,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lets a member with the bypass role explain outside the listed channels', async () => {
    addAiChatChannel(db, '2', 'elsewhere', 1);
    setAiChatBypassRole(db, '2', 'ai-guy', 1);
    const denied = interaction();
    await run(denied);
    expect(denied.reply).toHaveBeenCalledWith({
      content: menuReplies.off,
      flags: MessageFlags.Ephemeral,
    });
    // A raw interaction member: no display name, its roles as IDs.
    const holder = { ...interaction(), member: { roles: ['ai-guy'] } };
    await run(holder as never);
    expect(holder.deferReply).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not tie its answer to a member message', async () => {
    await run(interaction());
    expect(db.select().from(aiChatTurns).get()?.questionId).toBeNull();
  });

  it('stays out of the honeypot channel', async () => {
    setHoneypot(db, '2', '3', 'card-1', 1);
    const i = interaction();
    await run(i);
    expect(i.deferReply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['View Channel', PermissionFlagsBits.ViewChannel],
    ['Read Message History', PermissionFlagsBits.ReadMessageHistory],
  ])('answers a member without %s as for a missing message, unfetched', async (_name, bit) => {
    const i = interaction();
    // Without Administrator, which would grant everything.
    const rest = PermissionsBitField.All & ~(bit | PermissionFlagsBits.Administrator);
    i.memberPermissions = new PermissionsBitField(rest);
    await run(i);
    expect(i.reply).toHaveBeenCalledWith({
      content: menuReplies.badMessage,
      flags: MessageFlags.Ephemeral,
    });
    expect(i.deferReply).not.toHaveBeenCalled();
    expect(i.channel.messages.fetch).not.toHaveBeenCalled();
  });

  it('does not fetch where the bot cannot read', async () => {
    const i = interaction();
    i.appPermissions = new PermissionsBitField(PermissionFlagsBits.ViewChannel);
    await run(i);
    expect(i.reply).toHaveBeenCalledWith({
      content: menuReplies.cannot,
      flags: MessageFlags.Ephemeral,
    });
    expect(i.channel.messages.fetch).not.toHaveBeenCalled();
  });

  it('acknowledges before fetching, then refuses a missing message privately', async () => {
    const i = interaction();
    i.channel.messages.fetch.mockImplementation(async () => {
      expect(i.deferReply).toHaveBeenCalled();
      throw new Error('Unknown Message');
    });
    await run(i);
    expect(i.channel.messages.fetch).toHaveBeenCalledWith('t1');
    expect(i.deleteReply).toHaveBeenCalled();
    expect(i.followUp).toHaveBeenCalledWith({
      content: menuReplies.badMessage,
      flags: MessageFlags.Ephemeral,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('has nothing to explain in a message without text', async () => {
    const i = interaction({ content: '  ', embeds: [] });
    await run(i);
    expect(i.deleteReply).toHaveBeenCalled();
    expect(i.followUp).toHaveBeenCalledWith({
      content: menuReplies.noText,
      flags: MessageFlags.Ephemeral,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('removes the placeholder and says why privately when a limit holds it back', async () => {
    const d = deps();
    await run(interaction(), d);
    const again = interaction();
    await run(again, d);
    expect(again.editReply).not.toHaveBeenCalled();
    expect(again.deleteReply).toHaveBeenCalled();
    expect(again.followUp).toHaveBeenCalledWith({
      content: menuReplies.cooldown,
      flags: MessageFlags.Ephemeral,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('posts the out-of-budget notice once, as the reply, and keeps it', async () => {
    const d = deps({ capPico: 1 });
    const first = interaction();
    await run(first, d);
    expect(first.editReply.mock.calls[0]?.[0]).toMatchObject({ content: replies.outOfBudget });
    expect(first.deleteReply).not.toHaveBeenCalled();
    const second = interaction();
    second.user.id = '2';
    await run(second, d);
    expect(second.deleteReply).toHaveBeenCalled();
    expect(second.followUp).toHaveBeenCalledWith({
      content: menuReplies.budget,
      flags: MessageFlags.Ephemeral,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not read the channel for the menu itself, even when the server opted in', async () => {
    setAiChatChannelContext(db, '2', true, 1);
    const i = interaction();
    await run(i);
    // Only the explained message, never a page of recent ones.
    expect(i.channel.messages.fetch.mock.calls).toEqual([['t1']]);
    expect(i.editReply).toHaveBeenCalled();
  });

  it('removes the placeholder and says so privately when the answer cannot be posted', async () => {
    const i = interaction();
    i.editReply.mockRejectedValueOnce(new Error('Invalid Webhook Token'));
    await run(i);
    expect(i.deleteReply).toHaveBeenCalled();
    expect(i.followUp).toHaveBeenCalledWith({
      content: menuReplies.failed,
      flags: MessageFlags.Ephemeral,
    });
  });

  it('answers with a failure line when the provider fails, and does not remove it', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 400 }));
    const i = interaction();
    await run(i);
    expect(i.editReply.mock.calls[0]?.[0]).toMatchObject({ content: replies.failure });
    expect(i.deleteReply).not.toHaveBeenCalled();
  });
});

describe('parseMessageRef', () => {
  it('reads an ID or a message link, and nothing else', () => {
    expect(parseMessageRef(' 123456789012345678 ')).toEqual({ messageId: '123456789012345678' });
    expect(
      parseMessageRef(
        'https://discord.com/channels/111111111111111111/222222222222222222/333333333333333333',
      ),
    ).toEqual({
      guildId: '111111111111111111',
      channelId: '222222222222222222',
      messageId: '333333333333333333',
    });
    expect(
      parseMessageRef(
        '<https://ptb.discord.com/channels/111111111111111111/222222222222222222/333333333333333333>',
      )?.messageId,
    ).toBe('333333333333333333');
    for (const bad of [
      '',
      'hello',
      '12',
      'https://evil.example/channels/1/2/3',
      'https://discord.com/channels/@me/1/2',
    ]) {
      expect(parseMessageRef(bad)).toBeUndefined();
    }
  });

  it('returns only digits, whatever it is given (property)', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        const ref = parseMessageRef(text);
        if (ref) expect(ref.messageId).toMatch(/^\d{15,25}$/);
      }),
    );
  });
});
