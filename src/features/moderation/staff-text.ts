import { type EscapeMarkdownOptions, escapeMarkdown } from 'discord.js';

/** Where `<`, and `*` and `_` outside a link, sit while `escapeMarkdown` runs (`literalText`). */
const angleHole = '\u0000';
const underscoreHole = '\u0001';
const asteriskHole = '\u0002';
/**
 * An `_` or `*` that is not part of a link (`escapeMarkdown` leaves those, so links keep working).
 * Discord ends a link at whitespace or `<`, so one after `https://x.example<` is outside it.
 */
const underscoreOutsideLink = /(?<!https?:\/\/[^\s<]*)_/gu;
const asteriskOutsideLink = /(?<!https?:\/\/[^\s<]*)\*/gu;

/**
 * `text` shown as typed in a message: `escapeMarkdown` with `options`, plus every `<` (no mention,
 * channel, emoji, timestamp, command or `<id:...>` markup renders, but `<3` still reads `<3`).
 * Bare links keep working. Use `staffText` for staff-written text, `markdownName` (`ui/names.ts`)
 * for a name in the bot's voice.
 */
export function literalText(text: string, options: EscapeMarkdownOptions): string {
  // `<`, and `*` and `_` outside links, are held out of `escapeMarkdown`'s sight and escaped here:
  // after `<:` or `<a:` (an emoji's name) it leaves every later `_` unescaped, so `<:x __forged__`
  // would underline, and it leaves one of a run of four `_` or `*` (`____a____` would turn italic).
  // The holes are control characters Discord never shows, so any in the text become U+FFFD first.
  const held = text
    .replaceAll(angleHole, '\uFFFD')
    .replaceAll(underscoreHole, '\uFFFD')
    .replaceAll(asteriskHole, '\uFFFD')
    .replace(asteriskOutsideLink, asteriskHole)
    .replace(underscoreOutsideLink, underscoreHole)
    .replaceAll('<', angleHole);
  return escapeMarkdown(held, options)
    .replaceAll(angleHole, '\\<')
    .replaceAll(asteriskHole, '\\*')
    .replaceAll(underscoreHole, '\\_');
}

/**
 * Staff-written text (a case reason, a note, an AutoMod rule name, a server name on a staff card)
 * made safe to show inside a message, and shown as typed: Markdown and masked links are escaped,
 * the backslash itself (by `escapeMarkdown`, so a typed `\<@1>` cannot turn the escape off) and `<`
 * (no mention, channel, emoji, timestamp, command or `<id:...>` markup renders, but `<3` still
 * reads `<3`). Mentions never ping anyway (`allowedMentions`). Bare links
 * and invites still work: a server name in a DM to a member goes through `serverName`
 * (`ui/names.ts`) instead.
 */
export function staffText(text: string): string {
  return literalText(text, { maskedLink: true });
}

/** Cuts escaped text to `max` UTF-16 units with an ellipsis, never inside a pair or an escape. */
export function clipEscaped(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;

  // Keep escaped backslashes in pairs so the ellipsis never follows a dangling escape.
  let start = end;
  while (text[start - 1] === '\\') start--;
  return `${text.slice(0, end - ((end - start) % 2))}…`;
}

// Control characters except line breaks and tabs, plus format characters that can hide or
// reorder text on cards.
const invisible = /[^\P{Cc}\n\t]|[\p{Bidi_Control}\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/gu;

/** Normalise and bound untrusted text before storing it; render it with `staffText`. */
export function plainText(raw: string, max: number): string {
  const text = raw
    .replace(/\r\n?|[\u2028\u2029]/gu, '\n')
    .replace(invisible, '')
    .replace(/\t/gu, ' ')
    .replace(/ {2,}/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  // By code point, so a cut never leaves half a surrogate pair.
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join('').trimEnd() : text;
}

/**
 * Cuts `text` to `max` UTF-16 units, with an ellipsis when it was longer and never half an emoji.
 * discord.js measures button, menu and form texts this way and throws for a longer one, which stops
 * the whole message; `plainText` counts code points, so a label full of emoji passes it at twice
 * the length. Every stored text put into such a field goes through this.
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 2);
  const end = last >= 0xd800 && last <= 0xdbff ? max - 2 : max - 1;
  return `${text.slice(0, end)}…`;
}
