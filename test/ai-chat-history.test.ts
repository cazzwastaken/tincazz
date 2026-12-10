import { beforeEach, describe, expect, it } from 'vitest';
import { type Db, openDatabase } from '../src/db/index.js';
import { aiChatTurns } from '../src/db/schema.js';
import {
  aiChat,
  type Exchange,
  isTurn,
  loadHistory,
  memoryChars,
  pruneTurns,
  recordTurn,
} from '../src/features/ai-chat/index.js';

const now = 1_700_000_000_000;
let db: Db;

beforeEach(() => {
  db = openDatabase(':memory:');
});

const exchange = (replyId: string, parentId: string | null = null, over: Partial<Exchange> = {}) =>
  ({
    replyId,
    guildId: '2',
    channelId: '3',
    userId: '1',
    parentId,
    question: `q${replyId}`,
    answer: `a${replyId}`,
    ...over,
  }) satisfies Exchange;

const ids = (turns: { question: string }[]) => turns.map((turn) => turn.question);

describe('recordTurn and loadHistory', () => {
  it('reads a chain back oldest first', () => {
    recordTurn(db, exchange('r1'), now);
    recordTurn(db, exchange('r2', 'r1'), now);
    recordTurn(db, exchange('r3', 'r2'), now);
    expect(ids(loadHistory(db, 'r3'))).toEqual(['qr1', 'qr2', 'qr3']);
  });

  it('stops at the length of the chain, not at unrelated turns', () => {
    recordTurn(db, exchange('other'), now);
    recordTurn(db, exchange('r1'), now);
    expect(ids(loadHistory(db, 'r1'))).toEqual(['qr1']);
  });

  it('is empty for a message it does not know', () => {
    expect(loadHistory(db, 'nope')).toEqual([]);
    expect(isTurn(db, 'nope')).toBe(false);
    expect(isTurn(db, 'r1')).toBe(false);
    recordTurn(db, exchange('r1'), now);
    expect(isTurn(db, 'r1')).toBe(true);
  });

  it('keeps the newest turns that fit the budget and drops the older ones', () => {
    recordTurn(db, exchange('r1'), now);
    recordTurn(db, exchange('r2', 'r1'), now);
    recordTurn(db, exchange('r3', 'r2'), now);
    // Six characters per turn (`qr1` + `ar1`), so twelve characters fit exactly two of them.
    expect(ids(loadHistory(db, 'r3', 12))).toEqual(['qr2', 'qr3']);
  });

  it('always sends at least the newest turn, however long it is', () => {
    recordTurn(db, exchange('r1', null, { question: 'q'.repeat(1000), answer: 'a'.repeat(1000) }));
    expect(loadHistory(db, 'r1', 10)).toHaveLength(1);
  });

  it('stops on a cycle instead of looping', () => {
    recordTurn(db, exchange('r1', 'r2'), now);
    recordTurn(db, exchange('r2', 'r1'), now);
    expect(ids(loadHistory(db, 'r1'))).toEqual(['qr2', 'qr1']);
  });

  it('never walks more turns than the guard allows', () => {
    const guard = aiChat.memory.maxTurns;
    recordTurn(db, exchange('r0'), now);
    for (let i = 1; i <= guard + 5; i++) recordTurn(db, exchange(`r${i}`, `r${i - 1}`), now);
    expect(loadHistory(db, `r${guard + 5}`)).toHaveLength(guard);
  });

  it('caps at the configured token budget by default', () => {
    expect(memoryChars).toBe(aiChat.memory.maxTokens * aiChat.memory.charsPerToken);
  });

  it('ignores a duplicate reply id', () => {
    recordTurn(db, exchange('r1'), now);
    recordTurn(db, exchange('r1', null, { answer: 'new' }), now);
    expect(loadHistory(db, 'r1')).toEqual([{ question: 'qr1', answer: 'ar1' }]);
  });
});

describe('pruning', () => {
  const old = now - aiChat.memory.ttlMs - 1;

  it('drops turns past the time to live on the next answer', () => {
    recordTurn(db, exchange('old'), old);
    expect(loadHistory(db, 'old')).toHaveLength(1);
    recordTurn(db, exchange('new'), now);
    expect(
      db
        .select()
        .from(aiChatTurns)
        .all()
        .map((row) => row.replyId),
    ).toEqual(['new']);
  });

  it('prunes on its own too', () => {
    recordTurn(db, exchange('old'), old);
    pruneTurns(db, now);
    expect(db.select().from(aiChatTurns).all()).toEqual([]);
  });
});
