import { aiChat } from './config.js';

/** How an answer is posted: a plain message, or an embed whose description holds the text. */
export interface PlannedReply {
  /** An embed instead of a plain message. */
  embed: boolean;
  title?: string;
  /** The text to post, without the `EMBED:` line. */
  body: string;
}

const embedLine = /^EMBED[ \t]*:[ \t]*([^\n\r]*)(?:\r?\n([\s\S]*))?$/i;

/**
 * Decides how an answer goes out. The model asks for an embed with a first `EMBED: <title>` line
 * (tolerating case and spaces); an answer too long for one message becomes an embed too, so it is
 * never cut at 2000 characters. An `EMBED:` line with nothing after it is plain text.
 */
export function planReply(text: string): PlannedReply {
  const trimmed = text.trim();
  const match = embedLine.exec(trimmed);
  if (match) {
    const body = (match[2] ?? '').trim();
    const title = Array.from((match[1] ?? '').trim())
      .slice(0, aiChat.maxTitleChars)
      .join('');
    if (body !== '') return { embed: true, ...(title !== '' ? { title } : {}), body };
    if (title !== '') return { embed: false, body: title };
  }
  return { embed: Array.from(trimmed).length > aiChat.maxReplyChars, body: trimmed };
}
