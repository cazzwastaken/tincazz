import { type EffectName, effectNames, isEffectName } from './effects.js';
import { parseMessageLink } from './links.js';

export type BubbleStyle = 'transparent' | 'white';
export type TailSide = 'left' | 'right';

export interface BubbleArgs {
  style: BubbleStyle;
  tail: TailSide;
  url?: string;
  userId?: string;
}

const urlToken = /^<?(https?:\/\/[^\s<>]+)>?$/i;
const userToken = /^(?:<@!?(\d{17,20})>|(\d{17,20}))$/;

/**
 * Parses the words after `?bubble`: style, tail side and an optional source (link or user) in
 * any order. A repeated kind or an unknown word is a usage error.
 */
export function parseBubbleArgs(rest: string): BubbleArgs | { error: 'usage' } {
  let style: BubbleStyle | undefined;
  let tail: TailSide | undefined;
  let url: string | undefined;
  let userId: string | undefined;

  for (const token of rest.split(/\s+/).filter((t) => t.length > 0)) {
    const lower = token.toLowerCase();
    const urlMatch = urlToken.exec(token);
    const userMatch = userToken.exec(token);
    if (lower === 'white' || lower === 'transparent') {
      if (style) return { error: 'usage' };
      style = lower;
    } else if (lower === 'left' || lower === 'right') {
      if (tail) return { error: 'usage' };
      tail = lower;
    } else if (urlMatch?.[1]) {
      if (url) return { error: 'usage' };
      url = urlMatch[1];
    } else if (userMatch) {
      if (userId) return { error: 'usage' };
      userId = userMatch[1] ?? userMatch[2];
    } else {
      return { error: 'usage' };
    }
  }

  const args: BubbleArgs = { style: style ?? 'transparent', tail: tail ?? 'left' };
  if (url) args.url = url;
  if (userId) args.userId = userId;
  return args;
}

/**
 * Parses image text arguments: an optional leading link, then the text (newlines kept).
 * The allowlist check happens later, when the source is picked.
 */
export function parseImageTextArgs(rest: string): { url?: string; text: string } {
  const trimmed = rest.trim();
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  const urlMatch = match?.[1] ? urlToken.exec(match[1]) : null;
  if (urlMatch?.[1]) return { url: urlMatch[1], text: (match?.[2] ?? '').trim() };
  return { text: trimmed };
}

export function parseGifArgs(rest: string): { url?: string } | { error: 'usage' } {
  const trimmed = rest.trim();
  if (!trimmed) return {};
  const url = urlToken.exec(trimmed)?.[1];
  return url ? { url } : { error: 'usage' };
}

/** Parses the words after `?avatar`: nothing, or one mention or user ID. */
export function parseAvatarArgs(rest: string): { userId?: string } | { error: 'usage' } {
  const trimmed = rest.trim();
  if (!trimmed) return {};
  const match = userToken.exec(trimmed);
  const userId = match?.[1] ?? match?.[2];
  return userId ? { userId } : { error: 'usage' };
}

/**
 * Parses the words after `?quote`: nothing (quote the replied-to message) or exactly one message
 * link or ID. Anything else, free text included, is a usage error: only real messages are quoted,
 * so no text can be put in someone's mouth.
 */
export function parseQuoteArgs(rest: string): { link?: string } | { error: 'usage' } {
  const trimmed = rest.trim();
  if (!trimmed) return {};
  if (/\s/.test(trimmed) || !parseMessageLink(trimmed)) return { error: 'usage' };
  return { link: trimmed };
}

export interface EffectArgs {
  effect: EffectName;
  url?: string;
  userId?: string;
}

/**
 * Parses the words after `?effect` (an effect name, then an optional link or user, in any order) or
 * after an effect's own alias such as `?deepfry`, which is passed as `invoked` and then takes no
 * effect name. A repeated kind, an unknown word or no effect at all is a usage error.
 */
export function parseEffectArgs(
  rest: string,
  invoked?: EffectName,
): EffectArgs | { error: 'usage' } {
  let effect = invoked;
  let url: string | undefined;
  let userId: string | undefined;

  for (const token of rest.split(/\s+/).filter((t) => t.length > 0)) {
    const lower = token.toLowerCase();
    const urlMatch = urlToken.exec(token);
    const userMatch = userToken.exec(token);
    if (isEffectName(lower)) {
      if (effect) return { error: 'usage' };
      effect = lower;
    } else if (urlMatch?.[1]) {
      if (url) return { error: 'usage' };
      url = urlMatch[1];
    } else if (userMatch) {
      if (userId) return { error: 'usage' };
      userId = userMatch[1] ?? userMatch[2];
    } else {
      return { error: 'usage' };
    }
  }

  if (!effect) return { error: 'usage' };
  const args: EffectArgs = { effect };
  if (url) args.url = url;
  if (userId) args.userId = userId;
  return args;
}

/** A lone `|` (not part of a `||spoiler||` marker) splits the top line from the bottom one. */
const topBottomSplit = /(?<!\|)\|(?!\|)/;

/**
 * Parses `?meme` / `?motivate` text: an optional leading link, then `<top> | <bottom>`. Without a
 * `|` everything is the top line. Both lines empty, or an empty top with `requireTop`, is a usage
 * error. Sanitising (and the length check) happens later, with `sanitizeTopBottom`.
 */
export function parseTopBottomArgs(
  rest: string,
  options: { requireTop?: boolean } = {},
): { url?: string; top: string; bottom: string } | { error: 'usage' } {
  const { url, text } = parseImageTextArgs(rest);
  const match = topBottomSplit.exec(text);
  const top = (match ? text.slice(0, match.index) : text).trim();
  const bottom = match ? text.slice(match.index + 1).trim() : '';
  if (!top && (options.requireTop || !bottom)) return { error: 'usage' };
  return url === undefined ? { top, bottom } : { url, top, bottom };
}

/** Parses the words after `?petpet`: nothing, or one link, mention or user ID. */
export function parsePetpetArgs(
  rest: string,
): { url?: string; userId?: string } | { error: 'usage' } {
  const trimmed = rest.trim();
  if (!trimmed) return {};
  const url = urlToken.exec(trimmed)?.[1];
  if (url) return { url };
  const match = userToken.exec(trimmed);
  const userId = match?.[1] ?? match?.[2];
  return userId ? { userId } : { error: 'usage' };
}

export function gifUsage(prefix: string): string {
  return `Use \`${prefix}gif [link]\` with an image attached, an image link, or as a reply to an image. Or use \`/gif\`.`;
}

/**
 * The text after the prefix and the invoked command name or alias, newlines preserved (Sapphire's
 * lexer drops them). Empty when the content is not that command.
 */
export function commandRemainder(content: string, prefix: string, commandName: string): string {
  if (!content.toLowerCase().startsWith((prefix + commandName).toLowerCase())) return '';
  const after = content.slice(prefix.length + commandName.length);
  if (after.length > 0 && !/^\s/.test(after)) return '';
  return after.trim();
}

export function avatarUsage(prefix: string): string {
  return `Usage: \`${prefix}avatar [@user]\` (or \`${prefix}av\`), or reply to a message with it. Or use \`/avatar\`, or right-click a user > Apps > Avatar.`;
}

export function bubbleUsage(prefix: string): string {
  return `Usage: \`${prefix}bubble [white|transparent] [left|right] [link | @user]\`, with an image attached or as a reply to an image or a message (a message with text becomes a screenshot). Or use \`/bubble\`, or right-click a message > Apps > Bubble message.`;
}

export function captionUsage(prefix: string): string {
  return `Usage: \`${prefix}caption <text>\`, with an image attached or as a reply to one. Or use \`/caption\`.`;
}

export function effectUsage(prefix: string): string {
  return `Usage: \`${prefix}effect <effect> [link | @user]\`, or the effect as the command (like \`${prefix}deepfry\`), with an image attached or as a reply to one. Effects: ${effectNames.join(', ')}. Or use \`/effect\`.`;
}

export function motivateUsage(prefix: string): string {
  return `Usage: \`${prefix}motivate [link] <title> | <line under it>\` (the second line is optional), with an image attached or as a reply to one. Or use \`/motivate\`.`;
}

export function memeUsage(prefix: string): string {
  return `Usage: \`${prefix}meme [link] <top text> | <bottom text>\` (either side can be empty, like \`${prefix}meme | bottom only\`), with an image attached or as a reply to one. Or use \`/meme\`.`;
}

export function petpetUsage(prefix: string): string {
  return `Usage: \`${prefix}petpet [@user | link]\` (or \`${prefix}pet\`), or reply to a message with it (pets its image, or its author when it has none). Or use \`/petpet\`, or right-click a user > Apps > Pet.`;
}

export function quoteUsage(prefix: string): string {
  return `Usage: reply to a message with \`${prefix}quote\`, or \`${prefix}quote <message link or ID>\`. Or use \`/quote\`, or right-click a message > Apps > Quote message.`;
}
