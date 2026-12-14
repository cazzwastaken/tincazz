import { limits } from './config.js';
import { messages } from './errors.js';

/**
 * Why a reply chain ended where it did:
 * - `limit`: it has as many messages as asked for
 * - `top`: the oldest message is not a reply (a forward or a cross-channel reference counts as none)
 * - `missing`: the message it replies to is deleted or cannot be fetched
 * - `loop`: the reply points back at a message already in the chain
 * - `excluded`: the message it replies to cannot be quoted (a bot's, a webhook's, no text, too long)
 * - `budget`: the message it replies to would take the chain over its text limits
 * - `unreadable`: the chain was not walked at all: the bot or the invoker cannot read the channel's
 *   history there (or the bot is not in the server)
 */
export type ChainStop = 'limit' | 'top' | 'missing' | 'loop' | 'excluded' | 'budget' | 'unreadable';

export interface ChainWalk<T> {
  /** oldest first; the last one is the message the chain was started from */
  messages: T[];
  stop: ChainStop;
}

/** How the walk sees a conversation: plain functions, so it can run over a fake graph in tests. */
export interface ChainGraph<T> {
  id(message: T): string;
  /** the ID of the message `message` replies to, `null` when it is not a usable reply */
  parentId(message: T): string | null;
  /** the message with this ID, or `null` when it cannot be fetched */
  fetch(id: string): Promise<T | null>;
  /** whether `message` may join the chain; `newer` are the messages already in it, newest first */
  check(message: T, newer: readonly T[]): 'ok' | 'excluded' | 'budget';
}

/**
 * Walks up a reply chain from `start`: each step fetches the message the last one replies to and
 * keeps it when `check` allows. Stops at the first message that does not qualify or cannot be
 * fetched, at a loop, or at `max` messages, so it fetches at most `max - 1` messages. `start`
 * itself is not checked: the caller has already decided it can be quoted.
 */
export async function walkChain<T>(
  start: T,
  graph: ChainGraph<T>,
  max: number,
): Promise<ChainWalk<T>> {
  const chosen: T[] = [start];
  const seen = new Set([graph.id(start)]);
  const done = (stop: ChainStop): ChainWalk<T> => ({ messages: chosen.reverse(), stop });
  while (chosen.length < max) {
    const last = chosen[chosen.length - 1] as T;
    const parentId = graph.parentId(last);
    if (parentId === null) return done('top');
    if (seen.has(parentId)) return done('loop');
    seen.add(parentId);
    const parent = await graph.fetch(parentId);
    if (parent === null || graph.id(parent) !== parentId) return done('missing');
    const verdict = graph.check(parent, chosen);
    if (verdict !== 'ok') return done(verdict);
    chosen.push(parent);
  }
  return done('limit');
}

/**
 * Whether quote texts (already cleaned by `quoteText`) fit a chain together: at most
 * `limits.quoteChainChars` characters and `limits.quoteChainLines` lines in all.
 */
export function chainFits(texts: readonly string[]): boolean {
  let chars = 0;
  let lines = 0;
  for (const text of texts) {
    chars += [...text].length;
    lines += text.split('\n').length;
  }
  return chars <= limits.quoteChainChars && lines <= limits.quoteChainLines;
}

/**
 * What to tell someone who asked for a chain and got only the one message, or `null` when the
 * chain has more than one message or none was asked for.
 */
export function chainNote(asked: number, walk: { messages: unknown[]; stop: ChainStop }) {
  if (asked < 2 || walk.messages.length > 1) return null;
  switch (walk.stop) {
    case 'top':
      return messages.quoteChainNotReply;
    case 'unreadable':
      return messages.quoteChainUnreadable;
    case 'missing':
    case 'loop':
      return messages.quoteChainMissing;
    case 'excluded':
    case 'budget':
      return messages.quoteChainUnquotable;
    case 'limit':
      return null;
  }
}
