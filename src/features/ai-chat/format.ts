import { aiChat } from './config.js';

/** How an answer is posted: a plain message, or an embed whose description holds the text. */
export interface PlannedReply {
  /** An embed instead of a plain message. */
  embed: boolean;
  title?: string;
  /** The text to post, without the `EMBED:` line. */
  body: string;
  /** Too long for an embed: shown as an excerpt with the whole text attached as a file. */
  file?: boolean;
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
    if (body !== '') return sized({ embed: true, ...(title !== '' ? { title } : {}), body });
    if (title !== '') return { embed: false, body: title };
  }
  return sized({ embed: Array.from(trimmed).length > aiChat.maxReplyChars, body: trimmed });
}

/** An answer past an embed's room goes out as a file. */
function sized(plan: PlannedReply): PlannedReply {
  return Array.from(plan.body).length > aiChat.maxAnswerChars
    ? { ...plan, embed: false, file: true }
    : plan;
}

/**
 * The start of a long answer, for the message that carries the file: cut at a paragraph, line or
 * word where possible, with any code fence it cut open closed again.
 */
export function fileExcerpt(body: string): string {
  const chars = Array.from(body);
  if (chars.length <= aiChat.fileExcerptChars) return body;
  const head = chars.slice(0, aiChat.fileExcerptChars).join('');
  const floor = Math.floor(head.length / 2);
  let cut = head.length;
  for (const separator of ['\n\n', '\n', ' ']) {
    const at = head.lastIndexOf(separator);
    if (at >= floor) {
      cut = at;
      break;
    }
  }
  let excerpt = head.slice(0, cut).trimEnd();
  if ((excerpt.match(/```/g) ?? []).length % 2 === 1) excerpt += '\n```';
  return `${excerpt}…`;
}
