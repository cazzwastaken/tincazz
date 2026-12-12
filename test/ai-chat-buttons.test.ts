import { MessageFlags } from 'discord.js';
import { eq } from 'drizzle-orm';
import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { aiChatTurns } from '../src/db/schema.js';
import {
  type AiChatDeps,
  addAiChatChannel,
  aiChat,
  answerActionId,
  answerAgain,
  answerButtons,
  createLimits,
  decodeAnswerAction,
  menuReplies,
  openAnswerThread,
  ownWords,
  recordTurn,
  setAiChatBypassRole,
  setAiChatChannelContext,
  setAiChatEnabled,
  threadAnswerButtons,
} from '../src/features/ai-chat/index.js';

vi.mock('../src/features/logs/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/features/logs/send.js')>()),
  logMod: vi.fn(async () => true),
}));

const NOW = 1_700_000_000_000;
const completion = (content: string) =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

let db: ReturnType<typeof openDatabase>;
let fetchMock: ReturnType<typeof vi.fn>;

const deps = (): AiChatDeps => ({
  db,
  botId: 'bot',
  isCommand: () => false,
  logger: { warn: vi.fn(), error: vi.fn() },
  now: () => NOW,
  runtime: {
    apiKey: 'k',
    model: 'm',
    capPico: 1e12,
    fetch: fetchMock as unknown as typeof fetch,
    limits: createLimits(10_000, 20),
    retryDelayMs: 0,
  },
});

/** A button press on the bot's answer `r2`, a follow-up to `r1`, asked by user 1. */
function press(overrides: { userId?: string; messageId?: string } = {}) {
  const id = overrides.messageId ?? 'r2';
  const posted = { id, edit: vi.fn(async (_o: unknown) => ({ id })) };
  return {
    id: 'i1',
    guildId: '2',
    createdTimestamp: NOW,
    user: { id: overrides.userId ?? '1', username: 'asker', displayName: 'Asker' },
    member: { displayName: 'Asker' },
    guild: { name: 'Hacking', members: { me: { id: 'bot' } } },
    channel: { id: '3', name: 'general', isThread: () => false },
    message: posted,
    reply: vi.fn(async (_o: unknown) => ({})),
    deferUpdate: vi.fn(async () => undefined),
    followUp: vi.fn(async (_o: unknown) => ({})),
  };
}

const sentBody = () =>
  JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body));
const row = (id: string) => db.select().from(aiChatTurns).where(eq(aiChatTurns.replyId, id)).get();
const turn = (replyId: string, parentId: string | null, question: string, answer: string) =>
  recordTurn(
    db,
    { replyId, guildId: '2', channelId: '3', userId: '1', parentId, question, answer },
    NOW - 1000,
  );

beforeEach(() => {
  db = openDatabase(':memory:');
  fetchMock = vi.fn(async () => completion('A better answer.'));
  setAiChatEnabled(db, '2', true, 1);
  turn('r1', null, 'what is a pointer?', 'An address.');
  turn('r2', 'r1', 'and a reference?', 'An alias.');
});

describe('answer buttons', () => {
  it('never stream, since a failure must leave the old answer as it is', async () => {
    const d = deps();
    d.runtime.stream = true;
    const i = press();
    await answerAgain(i as never, d, 'redo', NOW);
    expect(sentBody().stream).toBe(false);
  });

  it('work for a bypass role holder outside the listed channels, and only for them', async () => {
    addAiChatChannel(db, '2', 'elsewhere', 1);
    setAiChatBypassRole(db, '2', 'ai-guy', 1);
    const without = press();
    await answerAgain(without as never, deps(), 'redo', NOW);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(without.message.edit).not.toHaveBeenCalled();
    // A raw interaction member: its roles as IDs.
    const holder = { ...press(), member: { roles: ['ai-guy'] } };
    await answerAgain(holder as never, deps(), 'redo', NOW + 20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(holder.message.edit).toHaveBeenCalled();
  });

  it('Regenerate asks the same question again from the turns before it, and edits in place', async () => {
    const i = press();
    await answerAgain(i as never, deps(), 'redo', NOW);
    expect(i.deferUpdate).toHaveBeenCalled();
    const body = sentBody();
    expect(body.messages.at(-1).content).toBe('and a reference?');
    expect(JSON.stringify(body.messages)).toContain('An address.');
    // The old answer is not part of what it is asked again from.
    expect(JSON.stringify(body.messages)).not.toContain('An alias.');
    const edit = i.message.edit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(edit.content).toBe('A better answer.');
    expect(edit.embeds).toEqual([]);
    expect(edit.files).toEqual([]);
    expect(edit.attachments).toEqual([]);
    expect(edit.components).toEqual(answerButtons);
    // A plain answer carries the "no link embeds" flag, which the edit sets again.
    expect(edit.flags).toBe(MessageFlags.SuppressEmbeds);
    expect(row('r2')).toMatchObject({
      answer: 'A better answer.',
      question: 'and a reference?',
      parentId: 'r1',
    });
  });

  describe('attachments of the original question', () => {
    const code = 'int main(void) { return 42; }';
    const original = {
      content: 'what does this do',
      author: { id: '1' },
      attachments: {
        values: () => [
          {
            name: 'Bingbing.c',
            url: 'https://cdn.discordapp.com/attachments/1/2/Bingbing.c',
            contentType: 'text/x-c',
            size: 30,
          },
        ],
      },
    };
    const withFiles = (fileFetch: typeof fetch) => {
      const d = deps();
      return { ...d, runtime: { ...d.runtime, fileFetch } };
    };

    it('Regenerate reads them again from the message the answer replied to', async () => {
      const i = press();
      (i.message as Record<string, unknown>).fetchReference = vi.fn(async () => original);
      const fileFetch = vi.fn(async () => new Response(code)) as unknown as typeof fetch;
      await answerAgain(i as never, withFiles(fileFetch), 'redo', NOW);
      expect(sentBody().messages.at(-1).content).toContain(code);
      expect(row('r2')?.question).toBe('and a reference?');
    });

    it('Regenerate still answers when the original message is gone', async () => {
      const i = press();
      (i.message as Record<string, unknown>).fetchReference = vi.fn(async () => {
        throw new Error('Unknown Message');
      });
      const fileFetch = vi.fn() as unknown as typeof fetch;
      await answerAgain(i as never, withFiles(fileFetch), 'redo', NOW);
      expect(fileFetch).not.toHaveBeenCalled();
      expect(i.message.edit).toHaveBeenCalled();
    });

    it('Shorter does not download anything: it rewrites the answer', async () => {
      const i = press();
      const reference = vi.fn(async () => original);
      (i.message as Record<string, unknown>).fetchReference = reference;
      const fileFetch = vi.fn() as unknown as typeof fetch;
      await answerAgain(i as never, withFiles(fileFetch), 'short', NOW);
      expect(reference).not.toHaveBeenCalled();
      expect(fileFetch).not.toHaveBeenCalled();
    });
  });

  it('clears the link-embed flag, the old text and files when the new answer is an embed', async () => {
    fetchMock.mockImplementation(async () => completion('EMBED: Compare\n**A**\n- one'));
    const i = press();
    await answerAgain(i as never, deps(), 'redo', NOW);
    const edit = i.message.edit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(edit.content).toBe('');
    expect(edit.embeds).toEqual([
      { title: 'Compare', description: '**A**\n- one', color: aiChat.embedColor },
    ]);
    expect(edit.flags).toBe(0);
    expect(edit.attachments).toEqual([]);
  });

  it('replaces an embed or file with a plain answer without leftovers', async () => {
    const i = press();
    await answerAgain(i as never, deps(), 'redo', NOW);
    const edit = i.message.edit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(edit.embeds).toEqual([]);
    expect(edit.attachments).toEqual([]);
  });

  it('Shorter puts this answer in front of the request and keeps the original question stored', async () => {
    fetchMock.mockImplementation(async () => completion('Short.'));
    const i = press();
    await answerAgain(i as never, deps(), 'short', NOW);
    const body = sentBody();
    expect(body.messages.at(-1).content).toBe(aiChat.shorterQuestion);
    expect(JSON.stringify(body.messages)).toContain('An alias.');
    expect(JSON.stringify(body.messages)).toContain('An address.');
    expect(row('r2')).toMatchObject({
      answer: 'Short.',
      question: 'and a reference?',
      parentId: 'r1',
    });
  });

  it('only lets the person who asked press them', async () => {
    const i = press({ userId: '99' });
    await answerAgain(i as never, deps(), 'redo', NOW);
    expect(i.reply).toHaveBeenCalledWith({
      content: menuReplies.notYours,
      flags: MessageFlags.Ephemeral,
    });
    expect(i.deferUpdate).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so privately when the conversation expired or the message is not an answer', async () => {
    const old = press();
    await answerAgain(old as never, deps(), 'redo', NOW + aiChat.memory.ttlMs + 5000);
    expect(old.reply).toHaveBeenCalledWith({
      content: menuReplies.expired,
      flags: MessageFlags.Ephemeral,
    });
    const other = press({ messageId: 'unknown' });
    await answerAgain(other as never, deps(), 'redo', NOW);
    expect(other.reply).toHaveBeenCalledWith({
      content: menuReplies.expired,
      flags: MessageFlags.Ephemeral,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not use a turn of another server', async () => {
    const i = press();
    (i as { guildId: string }).guildId = '9';
    await answerAgain(i as never, deps(), 'redo', NOW);
    expect(i.reply).toHaveBeenCalledWith({
      content: menuReplies.expired,
      flags: MessageFlags.Ephemeral,
    });
  });

  it('keeps the old answer when the new one fails, and says so privately', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 400 }));
    const i = press();
    await answerAgain(i as never, deps(), 'redo', NOW);
    expect(i.message.edit).not.toHaveBeenCalled();
    expect(i.followUp).toHaveBeenCalledWith({
      content: menuReplies.failed,
      flags: MessageFlags.Ephemeral,
    });
    expect(row('r2')?.answer).toBe('An alias.');
  });

  it('never replaces the answer with the out-of-budget notice, and says so privately', async () => {
    const d = deps();
    d.runtime.capPico = 1;
    const i = press();
    await answerAgain(i as never, d, 'redo', NOW);
    expect(i.message.edit).not.toHaveBeenCalled();
    expect(i.followUp).toHaveBeenCalledWith({
      content: menuReplies.budget,
      flags: MessageFlags.Ephemeral,
    });
    expect(row('r2')?.answer).toBe('An alias.');
  });

  it('does not search or read the channel for words that are only in the quoted excerpt', async () => {
    setAiChatChannelContext(db, '2', true, 1);
    turn('r3', null, '[replying to Pedro: "please summarize the latest news"] hmm', 'ok');
    const i = press({ messageId: 'r3' });
    const fetchRecent = vi.fn(async () => ({ values: () => [] }));
    (i as { channel: unknown }).channel = {
      id: '3',
      isThread: () => false,
      messages: { fetch: fetchRecent },
    };
    await answerAgain(i as never, deps(), 'redo', NOW);
    expect(fetchRecent).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is held back by the same cooldown as a question', async () => {
    const shared = deps();
    await answerAgain(press() as never, shared, 'redo', NOW);
    const again = press();
    await answerAgain(again as never, shared, 'redo', NOW);
    expect(again.message.edit).not.toHaveBeenCalled();
    expect(again.followUp).toHaveBeenCalledWith({
      content: menuReplies.cooldown,
      flags: MessageFlags.Ephemeral,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('works without a parent turn, and says AI chat is off when the server turned it off', async () => {
    const first = press({ messageId: 'r1' });
    await answerAgain(first as never, deps(), 'redo', NOW);
    expect(JSON.stringify(sentBody().messages)).not.toContain('An alias.');
    expect(row('r1')).toMatchObject({ answer: 'A better answer.', parentId: null });
    setAiChatEnabled(db, '2', false, 5);
    const off = press();
    await answerAgain(off as never, deps(), 'redo', NOW);
    expect(off.followUp).toHaveBeenCalledWith({
      content: menuReplies.off,
      flags: MessageFlags.Ephemeral,
    });
  });
});

describe('the Thread button', () => {
  function pressThread(
    overrides: {
      userId?: string;
      inThread?: boolean;
      thread?: { id: string } | null;
      allowed?: boolean;
      memberAllowed?: boolean;
      startThread?: ReturnType<typeof vi.fn>;
    } = {},
  ) {
    const thread = { id: 't1', send: vi.fn(async (_o: unknown) => ({})) };
    const startThread = overrides.startThread ?? vi.fn(async (_o: unknown) => thread);
    return {
      i: {
        ...press({ ...(overrides.userId ? { userId: overrides.userId } : {}) }),
        memberPermissions: { has: () => overrides.memberAllowed !== false },
        deferReply: vi.fn(async (_o: unknown) => ({})),
        editReply: vi.fn(async (_o: unknown) => ({})),
        channel: {
          id: '3',
          isThread: () => overrides.inThread === true,
          permissionsFor: () => ({ has: () => overrides.allowed !== false }),
        },
        message: { id: 'r2', thread: overrides.thread ?? null, startThread },
      },
      thread,
      startThread,
    };
  }
  /** What the presser was told: a private reply, or the deferred reply's edit. */
  const text = (i: { reply: ReturnType<typeof vi.fn>; editReply: ReturnType<typeof vi.fn> }) =>
    JSON.stringify([i.reply.mock.calls[0], i.editReply.mock.calls[0]]);

  it('opens a thread on the answer for the asker, with a neutral name, and says where', async () => {
    const { i, thread, startThread } = pressThread();
    await openAnswerThread(i as never, deps(), NOW);
    const options = startThread.mock.calls[0]?.[0] as { name: string };
    expect(options.name).toBe('AI chat with Asker');
    expect(thread.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(thread.send.mock.calls[0])).toContain('"parse":[]');
    expect(text(i)).toContain('<#t1>');
    // Deferred privately before the thread is started, so a slow start cannot fail the press.
    expect(i.deferReply.mock.calls[0]?.[0]).toMatchObject({ flags: MessageFlags.Ephemeral });
    expect(i.deferReply.mock.invocationCallOrder[0]).toBeLessThan(
      startThread.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('refuses someone else, an answer in a thread, missing permissions, and a failed start', async () => {
    const other = pressThread({ userId: '8' });
    await openAnswerThread(other.i as never, deps(), NOW);
    expect(text(other.i)).toContain(menuReplies.notYours);
    const inThread = pressThread({ inThread: true });
    await openAnswerThread(inThread.i as never, deps(), NOW);
    expect(text(inThread.i)).toContain(menuReplies.alreadyThread);
    const denied = pressThread({ allowed: false });
    await openAnswerThread(denied.i as never, deps(), NOW);
    expect(text(denied.i)).toContain(menuReplies.noThreads);
    const memberDenied = pressThread({ memberAllowed: false });
    await openAnswerThread(memberDenied.i as never, deps(), NOW);
    expect(text(memberDenied.i)).toContain(menuReplies.noThreads);
    const failing = pressThread({
      startThread: vi.fn(async () => {
        throw new Error('Missing Permissions');
      }),
    });
    await openAnswerThread(failing.i as never, deps(), NOW);
    expect(text(failing.i)).toContain(menuReplies.noThreads);
    for (const { startThread } of [other, inThread, denied, memberDenied]) {
      expect(startThread).not.toHaveBeenCalled();
    }
  });

  it('points to the thread the answer already has', async () => {
    const { i, startThread } = pressThread({ thread: { id: 't9' } });
    await openAnswerThread(i as never, deps(), NOW);
    expect(startThread).not.toHaveBeenCalled();
    expect(text(i)).toContain('<#t9>');
  });
});

describe('ownWords', () => {
  it('drops the replied-to excerpt and nothing else', () => {
    expect(ownWords('[replying to Pedro: "hola"] what is this?')).toBe('what is this?');
    expect(ownWords('[replying to A: "say "] x"] real question')).toBe('real question');
    expect(ownWords('plain question')).toBe('plain question');
    expect(ownWords('[replying to nothing closed')).toBe('[replying to nothing closed');
  });

  it('never returns more than it was given (property)', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        expect(text.endsWith(ownWords(text))).toBe(true);
      }),
    );
  });
});

describe('answer button ids', () => {
  it('round-trips both actions', () => {
    expect(decodeAnswerAction(answerActionId('redo'))).toBe('redo');
    expect(decodeAnswerAction(answerActionId('short'))).toBe('short');
  });

  it('decodes nothing else (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 60 }), (id) => {
        const action = decodeAnswerAction(id);
        if (action !== undefined) expect(answerActionId(action)).toBe(id);
      }),
    );
    expect(decodeAnswerAction('aichat:redo:extra')).toBeUndefined();
    expect(decodeAnswerAction('help:redo')).toBeUndefined();
  });

  it('is the row under every answer, within Discord limits; no Thread button inside a thread', () => {
    const [row] = answerButtons;
    expect(row.components.map((b) => b.custom_id)).toEqual([
      'aichat:redo',
      'aichat:short',
      'aichat:thread',
    ]);
    for (const button of row.components) {
      expect(button.custom_id.length).toBeLessThanOrEqual(100);
      expect(button.label.length).toBeLessThanOrEqual(80);
    }
    expect(threadAnswerButtons[0].components.map((b) => b.custom_id)).toEqual([
      'aichat:redo',
      'aichat:short',
    ]);
    expect(decodeAnswerAction('aichat:thread')).toBe('thread');
  });
});
