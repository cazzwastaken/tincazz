import { and, desc, eq, gte, inArray, lt } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { aiChatTurns } from '../../db/schema.js';
import { aiChat } from './config.js';

/** One earlier exchange: what was asked and what was answered. */
export interface Turn {
  question: string;
  answer: string;
}

/** A finished exchange to remember, keyed by the ID of the answer message. */
export interface Exchange extends Turn {
  replyId: string;
  guildId: string;
  channelId: string;
  userId: string;
  /** The answer this question replied to, if the question was a follow-up. */
  parentId: string | null;
  /** The member's question message, when the question was one (not an interaction). */
  questionId?: string | null;
}

/** The characters of earlier turns one prompt may carry. */
export const memoryChars = aiChat.memory.maxTokens * aiChat.memory.charsPerToken;

/**
 * Keeps one exchange, and drops the turns that outlived the time to live. Nothing here throws for
 * a duplicate reply ID: recording the same message again (a regenerated answer) replaces it.
 */
export function recordTurn(db: DbOrTx, exchange: Exchange, now: number = Date.now()): void {
  db.transaction((tx) => {
    tx.delete(aiChatTurns)
      .where(lt(aiChatTurns.createdAt, now - aiChat.memory.ttlMs))
      .run();
    tx.insert(aiChatTurns)
      .values({
        replyId: exchange.replyId,
        guildId: exchange.guildId,
        channelId: exchange.channelId,
        userId: exchange.userId,
        parentId: exchange.parentId,
        question: exchange.question,
        answer: exchange.answer,
        createdAt: now,
        questionId: exchange.questionId ?? null,
      })
      // A regenerated answer edits its message in place, so the same ID is recorded again. Its
      // question message stays the one first recorded.
      .onConflictDoUpdate({
        target: aiChatTurns.replyId,
        set: { question: exchange.question, answer: exchange.answer, createdAt: now },
      })
      .run();
  });
}

/** Which turns count: one server's, and none past the time to live (rows are pruned lazily). */
export interface TurnScope {
  guildId?: string;
  now?: number;
}

function turnWhere(replyId: string, { guildId, now = Date.now() }: TurnScope) {
  return and(
    eq(aiChatTurns.replyId, replyId),
    gte(aiChatTurns.createdAt, now - aiChat.memory.ttlMs),
    guildId === undefined ? undefined : eq(aiChatTurns.guildId, guildId),
  );
}

/**
 * The conversation that ends at `replyId`, oldest turn first. Walks `parent_id` back until the
 * character budget is spent, so a long chain sends only what fits. Empty when the message is not
 * one of the bot's answers (a reply to a member, a message from before a restart of an old build),
 * or when the turn outlived its time to live or belongs to another server.
 */
export function loadHistory(
  db: DbOrTx,
  replyId: string,
  maxChars: number = memoryChars,
  scope: TurnScope = {},
): Turn[] {
  const turns: Turn[] = [];
  const seen = new Set<string>();
  let chars = 0;
  let id: string | null = replyId;
  while (id !== null && !seen.has(id) && turns.length < aiChat.memory.maxTurns) {
    seen.add(id);
    const row = db.select().from(aiChatTurns).where(turnWhere(id, scope)).get();
    if (!row) break;
    // An exchange that alone fills the budget is still worth sending, if nothing else fits.
    if (turns.length > 0 && chars + row.question.length + row.answer.length > maxChars) break;
    turns.push({ question: row.question, answer: row.answer });
    chars += row.question.length + row.answer.length;
    id = row.parentId;
  }
  return turns.reverse();
}

/** One remembered answer with who asked and what it continued, or undefined (unknown, expired, other server). */
export function getTurn(db: DbOrTx, replyId: string, scope: TurnScope = {}) {
  return db.select().from(aiChatTurns).where(turnWhere(replyId, scope)).get();
}

/** Whether a message ID is one of the bot's remembered answers (in time, in this server). */
export function isTurn(db: DbOrTx, replyId: string, scope: TurnScope = {}): boolean {
  return (
    db
      .select({ id: aiChatTurns.replyId })
      .from(aiChatTurns)
      .where(turnWhere(replyId, scope))
      .get() !== undefined
  );
}

/**
 * The asker's own newest answer in this channel from the last `aiChat.memory.followUpWindowMs`,
 * so a fresh mention soon after continues that conversation. Only their own turns: someone else's
 * conversation is never picked up.
 */
export function latestTurn(
  db: DbOrTx,
  where: {
    guildId: string;
    channelId: string;
    /** Only this person's turns; every turn in the channel when left out. */
    userId?: string;
    now: number;
    /** How old the turn may be (default `aiChat.memory.followUpWindowMs`). */
    withinMs?: number;
  },
): string | undefined {
  const within = Math.min(where.withinMs ?? aiChat.memory.followUpWindowMs, aiChat.memory.ttlMs);
  return db
    .select({ id: aiChatTurns.replyId })
    .from(aiChatTurns)
    .where(
      and(
        eq(aiChatTurns.guildId, where.guildId),
        eq(aiChatTurns.channelId, where.channelId),
        where.userId === undefined ? undefined : eq(aiChatTurns.userId, where.userId),
        gte(aiChatTurns.createdAt, where.now - within),
      ),
    )
    .orderBy(desc(aiChatTurns.createdAt))
    .limit(1)
    .get()?.id;
}

/** The newest turn that answered this member message (in time, in this server), if any. */
export function turnForQuestion(db: DbOrTx, questionId: string, scope: TurnScope = {}) {
  const { guildId, now = Date.now() } = scope;
  return db
    .select()
    .from(aiChatTurns)
    .where(
      and(
        eq(aiChatTurns.questionId, questionId),
        gte(aiChatTurns.createdAt, now - aiChat.memory.ttlMs),
        guildId === undefined ? undefined : eq(aiChatTurns.guildId, guildId),
      ),
    )
    .orderBy(desc(aiChatTurns.createdAt))
    .limit(1)
    .get();
}

/**
 * Forgets the turns that answered these (deleted) member messages in one server and returns their
 * answers, so those can be deleted too: a question taken back takes its answer with it.
 */
export function forgetQuestions(
  db: DbOrTx,
  guildId: string,
  questionIds: readonly string[],
): { replyId: string; channelId: string }[] {
  if (questionIds.length === 0) return [];
  return db
    .delete(aiChatTurns)
    .where(and(eq(aiChatTurns.guildId, guildId), inArray(aiChatTurns.questionId, [...questionIds])))
    .returning({ replyId: aiChatTurns.replyId, channelId: aiChatTurns.channelId })
    .all();
}

/** Deletes every stored turn older than the time to live; returns how many went. */
export function pruneTurns(db: DbOrTx, now: number = Date.now()): number {
  return db
    .delete(aiChatTurns)
    .where(lt(aiChatTurns.createdAt, now - aiChat.memory.ttlMs))
    .run().changes;
}
