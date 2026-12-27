import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db/index.js';
import { aiChatTurns } from '../src/db/schema.js';
import {
  type AiChatDeps,
  aiChat,
  answerEditedQuestion,
  createLimits,
  deleteAnswer,
  type EditedQuestion,
  forgetDeletedQuestions,
  isAnsweredQuestion,
  recordTurn,
  setAiChatEnabled,
} from '../src/features/ai-chat/index.js';
import { testDatabase } from './support/db.js';

vi.mock('../src/features/logs/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/features/logs/send.js')>()),
  logMod: vi.fn(async () => true),
}));

const BOT = '123456789012345678';
const NOW = 1_700_000_000_000;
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

const deps = (): AiChatDeps => ({
  db,
  botId: BOT,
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

/** Answer `a1` to question `q1` by user 1, and answer `a2` (a follow-up of `a1`) to `q2`. */
function seed() {
  const turn = (replyId: string, questionId: string, parentId: string | null, question: string) =>
    recordTurn(
      db,
      {
        replyId,
        questionId,
        guildId: '2',
        channelId: '3',
        userId: '1',
        parentId,
        question,
        answer: `answer to ${question}`,
      },
      NOW - 60_000,
    );
  turn('a1', 'q1', null, 'what is a pointer?');
  turn('a2', 'q2', 'a1', 'and a reference?');
}

const row = (replyId: string) =>
  db.select().from(aiChatTurns).where(eq(aiChatTurns.replyId, replyId)).get();

beforeEach(() => {
  db = testDatabase();
  fetchMock = vi.fn(async () => completion('A fresh answer.'));
  setAiChatEnabled(db, '2', true, 1);
  seed();
});

describe('deleted questions', () => {
  it('forget the turns and delete the answers of exactly those questions', async () => {
    const deleted: string[] = [];
    const count = await forgetDeletedQuestions(db, '2', ['q2', 'unrelated'], async (c, a) => {
      deleted.push(`${c}/${a}`);
    });
    expect(count).toBe(1);
    expect(deleted).toEqual(['3/a2']);
    expect(row('a2')).toBeUndefined();
    expect(row('a1')).toBeDefined();
  });

  it("never touch another server's turns, and survive a failed delete", async () => {
    expect(await forgetDeletedQuestions(db, '9', ['q1'], async () => undefined)).toBe(0);
    expect(row('a1')).toBeDefined();
    const failing = vi.fn(async () => {
      throw new Error('Unknown Message');
    });
    await expect(forgetDeletedQuestions(db, '2', ['q1', 'q2'], failing)).resolves.toBe(2);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('keep the question message of a turn recorded again (a regenerated answer)', () => {
    recordTurn(
      db,
      {
        replyId: 'a1',
        guildId: '2',
        channelId: '3',
        userId: '1',
        parentId: null,
        question: 'what is a pointer?',
        answer: 'regenerated',
        questionId: null,
      },
      NOW,
    );
    expect(row('a1')?.questionId).toBe('q1');
    expect(isAnsweredQuestion(db, 'q1', '2', NOW)).toBe(true);
    expect(isAnsweredQuestion(db, 'q1', '9', NOW)).toBe(false);
    expect(isAnsweredQuestion(db, 'a1', '2', NOW)).toBe(false);
    expect(isAnsweredQuestion(db, 'q1', '2', NOW + aiChat.memory.ttlMs + 1)).toBe(false);
  });

  it('delete an answer only in a text channel the bot can fetch', async () => {
    const remove = vi.fn(async () => undefined);
    await deleteAnswer(
      { fetch: async () => ({ isTextBased: () => true, messages: { delete: remove } }) },
      '3',
      'a1',
    );
    expect(remove).toHaveBeenCalledWith('a1');
    remove.mockClear();
    await deleteAnswer({ fetch: async () => ({ isTextBased: () => false }) }, '3', 'a1');
    await deleteAnswer(
      {
        fetch: async () => {
          throw new Error('Missing Access');
        },
      },
      '3',
      'a1',
    );
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('edited questions', () => {
  function edited(content: string, overrides: Partial<EditedQuestion['message']> = {}) {
    const answer = { edit: vi.fn(async (_o: unknown) => ({})) };
    const question: EditedQuestion = {
      message: {
        id: 'q2',
        content,
        author: { bot: false, id: '1' },
        guildId: '2',
        channelId: '3',
        createdTimestamp: NOW - 60_000,
        channel: { id: '3', isThread: () => false } as never,
        reply: vi.fn(async () => ({})),
        ...overrides,
      },
      previousContent: `<@${BOT}> and a reference?`,
      fetchAnswer: vi.fn(async () => answer),
    };
    return { question, answer };
  }

  it('answers the new words again, in place, from the same earlier turns', async () => {
    const { question, answer } = edited(`<@${BOT}> and a reference in C++?`);
    expect(await answerEditedQuestion(question, deps())).toBe('edited');
    expect(question.fetchAnswer).toHaveBeenCalledWith('a2');
    const body = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body),
    );
    expect(body.messages.at(-1).content).toBe('and a reference in C++?');
    expect(JSON.stringify(body.messages)).toContain('answer to what is a pointer?');
    expect(JSON.stringify(body.messages)).not.toContain('answer to and a reference?');
    expect((answer.edit.mock.calls[0]?.[0] as { content?: string } | undefined)?.content).toBe(
      'A fresh answer.',
    );
    expect(row('a2')).toMatchObject({
      question: 'and a reference in C++?',
      answer: 'A fresh answer.',
      parentId: 'a1',
      questionId: 'q2',
    });
    // The old message is replied to in place: no new message is posted.
    expect(question.message.reply).not.toHaveBeenCalled();
  });

  it('ignores an edit that leaves the words alone, comes too late, or is not the asker', async () => {
    const same = edited(`<@${BOT}> and a reference?`);
    same.question.previousContent = null;
    expect(await answerEditedQuestion(same.question, deps())).toBe('unchanged');
    const preview = edited(`<@${BOT}> and a reference?`);
    expect(await answerEditedQuestion(preview.question, deps())).toBe('unchanged');
    const late = edited(`<@${BOT}> changed`, {
      createdTimestamp: NOW - aiChat.editWindowMs - 1,
    });
    expect(await answerEditedQuestion(late.question, deps())).toBe('late');
    const other = edited(`<@${BOT}> changed`, { author: { bot: false, id: '8' } });
    expect(await answerEditedQuestion(other.question, deps())).toBe('unknown');
    const unknown = edited(`<@${BOT}> changed`, { id: 'q-unknown' });
    expect(await answerEditedQuestion(unknown.question, deps())).toBe('unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing when the answer is gone, and keeps the old answer when asking fails', async () => {
    const gone = edited(`<@${BOT}> changed`);
    gone.question.fetchAnswer = async () => {
      throw new Error('Unknown Message');
    };
    expect(await answerEditedQuestion(gone.question, deps())).toBe('gone');

    fetchMock.mockImplementation(async () => new Response('nope', { status: 500 }));
    const { question, answer } = edited(`<@${BOT}> changed`);
    expect(await answerEditedQuestion(question, deps())).toEqual({
      status: 'skipped',
      reason: 'failed',
    });
    expect(answer.edit).not.toHaveBeenCalled();
    expect(row('a2')?.answer).toBe('answer to and a reference?');
  });

  it('counts as a question for the cooldown', async () => {
    const d = deps();
    d.runtime.limits.check('1', NOW);
    const { question, answer } = edited(`<@${BOT}> changed`);
    expect(await answerEditedQuestion(question, d)).toEqual({
      status: 'skipped',
      reason: 'cooldown',
    });
    expect(answer.edit).not.toHaveBeenCalled();
  });
});
