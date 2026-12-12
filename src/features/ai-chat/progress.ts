import { aiChat } from './config.js';
import { editPayload } from './edit.js';
import type { ReplyOptions } from './respond.js';
import { replyOptions } from './respond.js';

/** What a word the model may be in the middle of writing could still turn into. */
const startsAs = (text: string, word: string) =>
  text.length < word.length && word.startsWith(text.toUpperCase());

/**
 * The part of a streamed answer that may be shown while it is still being written, or undefined
 * when nothing should be shown yet: reasoning (even a `<think>` tag cut in half) is never shown,
 * neither is a `SEARCH:` request (or what could still become one), and an `EMBED:` line shows only
 * its body. Too little text shows nothing, so the reply does not flicker into existence.
 */
export function visibleProgress(raw: string): string | undefined {
  const withoutThinking = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '')
    .replace(/<(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$/i, '');
  let text = withoutThinking.trimStart().replace(/^[`"']+/, '');
  if (/^SEARCH\s*:/i.test(text) || startsAs(text.replace(/\s/g, ''), 'SEARCH:')) return undefined;
  if (/^EMBED\s*:/i.test(text)) {
    const newline = text.indexOf('\n');
    if (newline === -1) return undefined;
    text = text.slice(newline + 1);
  } else if (startsAs(text.replace(/\s/g, ''), 'EMBED:')) {
    return undefined;
  }
  text = text.trim();
  if (Array.from(text).length < aiChat.stream.minChars) return undefined;
  const chars = Array.from(text);
  const room = aiChat.maxReplyChars - aiChat.stream.cursor.length - 2;
  return chars.length <= room ? text : `${chars.slice(0, room - 1).join('')}…`;
}

/** A reply that is being written: shown as it grows, then replaced by the finished answer. */
export interface Progress {
  /** The text so far, as the provider streams it; shown at most every `aiChat.stream.editMs`. */
  show(raw: string): void;
  /**
   * Waits for anything still being posted, then replaces the reply with the finished answer (with
   * its buttons). `posted: false` when no reply was ever posted, so the caller posts the answer
   * itself; otherwise `id` is the reply's message ID, or undefined when the final edit failed.
   */
  finish(
    final: ReplyOptions,
  ): Promise<{ posted: false } | { posted: true; id: string | undefined }>;
}

/**
 * Posts and edits one reply as the answer streams in. At most one post or edit is pending at a
 * time and it shows the newest text when it runs, so a fast stream never queues a backlog of
 * edits; the throttle counts from the first post being queued, not from when it lands. A failed
 * edit is simply skipped (the finished answer still replaces it), and nothing is posted until
 * there is text worth showing. `post` is the question's own reply; `edit` changes a posted reply
 * (a message edit, or the interaction reply again).
 */
export function createProgress(io: {
  post(options: ReplyOptions): Promise<unknown>;
  edit(posted: unknown, options: ReplyOptions): Promise<unknown>;
  now?: () => number;
}): Progress {
  const now = io.now ?? Date.now;
  let posted: unknown;
  let latest: string | undefined;
  let lastAt: number | undefined;
  let pending = false;
  let closed = false;
  let chain: Promise<void> = Promise.resolve();
  const progressReply = (text: string) => replyOptions(`${text} ${aiChat.stream.cursor}`);

  return {
    show(raw) {
      if (closed) return;
      const text = visibleProgress(raw);
      if (text === undefined || text === latest) return;
      latest = text;
      // A pending step shows `latest` when it runs, so the newest text is not lost.
      if (pending) return;
      if (lastAt !== undefined && now() - lastAt < aiChat.stream.editMs) return;
      lastAt = now();
      pending = true;
      chain = chain
        .then(async () => {
          if (closed || latest === undefined) return;
          const shown = progressReply(latest);
          if (posted === undefined) posted = await io.post(shown);
          else await io.edit(posted, shown);
        })
        .catch(() => undefined)
        .finally(() => {
          pending = false;
        });
    },
    async finish(final) {
      closed = true;
      await chain;
      if (posted === undefined) return { posted: false };
      try {
        await io.edit(posted, final);
        return { posted: true, id: (posted as { id?: string } | null)?.id };
      } catch {
        return { posted: true, id: undefined };
      }
    },
  };
}

/** How a message reply is edited: a full edit payload, flags included (they can be cleared). */
export const editMessageReply = (posted: unknown, options: ReplyOptions) =>
  (posted as { edit(payload: unknown): Promise<unknown> }).edit({
    ...editPayload(options),
    flags: options.flags ?? 0,
  });
