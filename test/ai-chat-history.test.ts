import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { aiChatTurns } from '../src/db/schema.js';
import {
  aiChat,
  type Exchange,
  isTurn,
  latestTurn,
  loadHistory,
  memoryChars,
  recordTurn,
  type TurnScope,
} from '../src/features/ai-chat/index.js';
import { testDatabase } from './support/db.js';

const now = 1_700_000_000_000;
let db: Db;

beforeEach(() => {
  db = testDatabase();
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

const load = (replyId: string, max: number = memoryChars, scope: TurnScope = {}) =>
  loadHistory(db, replyId, max, { now, ...scope });
const has = (replyId: string, scope: TurnScope = {}) => isTurn(db, replyId, { now, ...scope });

const ids = (turns: { question: string }[]) => turns.map((turn) => turn.question);

describe('recordTurn and loadHistory', () => {
  it('reads a chain back oldest first', () => {
    recordTurn(db, exchange('r1'), now);
    recordTurn(db, exchange('r2', 'r1'), now);
    recordTurn(db, exchange('r3', 'r2'), now);
    expect(ids(load('r3'))).toEqual(['qr1', 'qr2', 'qr3']);
  });

  it('stops at the length of the chain, not at unrelated turns', () => {
    recordTurn(db, exchange('other'), now);
    recordTurn(db, exchange('r1'), now);
    expect(ids(load('r1'))).toEqual(['qr1']);
  });

  it('is empty for a message it does not know', () => {
    expect(load('nope')).toEqual([]);
    expect(has('nope')).toBe(false);
    expect(has('r1')).toBe(false);
    recordTurn(db, exchange('r1'), now);
    expect(has('r1')).toBe(true);
  });

  it('keeps the newest turns that fit the budget and drops the older ones', () => {
    recordTurn(db, exchange('r1'), now);
    recordTurn(db, exchange('r2', 'r1'), now);
    recordTurn(db, exchange('r3', 'r2'), now);
    // Six characters per turn (`qr1` + `ar1`), so twelve characters fit exactly two of them.
    expect(ids(load('r3', 12))).toEqual(['qr2', 'qr3']);
  });

  it('always sends at least the newest turn, however long it is', () => {
    recordTurn(db, exchange('r1', null, { question: 'q'.repeat(1000), answer: 'a'.repeat(1000) }));
    expect(load('r1', 10)).toHaveLength(1);
  });

  it('stops on a cycle instead of looping', () => {
    recordTurn(db, exchange('r1', 'r2'), now);
    recordTurn(db, exchange('r2', 'r1'), now);
    expect(ids(load('r1'))).toEqual(['qr2', 'qr1']);
  });

  it('never walks more turns than the guard allows', () => {
    const guard = aiChat.memory.maxTurns;
    recordTurn(db, exchange('r0'), now);
    for (let i = 1; i <= guard + 5; i++) recordTurn(db, exchange(`r${i}`, `r${i - 1}`), now);
    expect(load(`r${guard + 5}`)).toHaveLength(guard);
  });

  it('caps at the configured token budget by default', () => {
    expect(memoryChars).toBe(aiChat.memory.maxTokens * aiChat.memory.charsPerToken);
  });

  it('replaces a turn recorded again under the same reply id (a regenerated answer)', () => {
    recordTurn(db, exchange('r1'), now);
    recordTurn(db, exchange('r1', null, { answer: 'new' }), now);
    expect(load('r1')).toEqual([{ question: 'qr1', answer: 'new' }]);
  });
});

describe('latestTurn', () => {
  const where = { guildId: '2', channelId: '3', userId: '1' };

  it("finds the asker's own newest answer in that channel within the window", () => {
    recordTurn(db, exchange('r1'), now - 2_000);
    recordTurn(db, exchange('r2'), now - 1_000);
    recordTurn(db, exchange('r3', null, { userId: '9' }), now - 500);
    recordTurn(db, exchange('r4', null, { channelId: '4' }), now - 500);
    recordTurn(db, exchange('r5', null, { guildId: '5' }), now - 500);
    expect(latestTurn(db, { ...where, now })).toBe('r2');
    expect(latestTurn(db, { ...where, userId: '9', now })).toBe('r3');
  });

  it('finds nothing once the window has passed', () => {
    recordTurn(db, exchange('r1'), now - aiChat.memory.followUpWindowMs - 1);
    expect(latestTurn(db, { ...where, now })).toBeUndefined();
    recordTurn(db, exchange('r2'), now - aiChat.memory.followUpWindowMs);
    expect(latestTurn(db, { ...where, now })).toBe('r2');
  });
});

describe('pruning', () => {
  const old = now - aiChat.memory.ttlMs - 1;

  it('drops turns past the time to live on the next answer', () => {
    recordTurn(db, exchange('old'), old);
    expect(load('old', memoryChars, { now: old + 1 })).toHaveLength(1);
    recordTurn(db, exchange('new'), now);
    expect(
      db
        .select()
        .from(aiChatTurns)
        .all()
        .map((row) => row.replyId),
    ).toEqual(['new']);
  });

  it('ignores a turn past the time to live on read, before anything prunes it', () => {
    recordTurn(db, exchange('old'), old);
    expect(load('old', memoryChars, { now })).toEqual([]);
    expect(has('old', { now })).toBe(false);
    expect(has('old', { now: old + 1 })).toBe(true);
  });

  it('stops a chain at an expired turn', () => {
    recordTurn(db, exchange('r1'), now - aiChat.memory.ttlMs - 1);
    // Inserted by hand: recordTurn would have pruned the expired parent.
    db.insert(aiChatTurns)
      .values({ ...exchange('r2', 'r1'), createdAt: now, question: 'qr2', answer: 'ar2' })
      .run();
    expect(ids(load('r2', memoryChars, { now }))).toEqual(['qr2']);
  });
});

describe('server scope', () => {
  it("does not read another server's turn, nor follow a chain into one", () => {
    recordTurn(db, exchange('r1', null, { guildId: '9' }), now);
    recordTurn(db, exchange('r2', 'r1'), now);
    expect(load('r1', memoryChars, { guildId: '2', now })).toEqual([]);
    expect(has('r1', { guildId: '2', now })).toBe(false);
    expect(has('r1', { guildId: '9', now })).toBe(true);
    expect(ids(load('r2', memoryChars, { guildId: '2', now }))).toEqual(['qr2']);
  });
});
