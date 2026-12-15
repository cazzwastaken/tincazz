import { topBottomSplitIndex } from '../args.js';
import { ImagingError, messages } from '../errors.js';
import { type MentionNames, sanitizeCaption } from '../text.js';
import { type FrameStyle, frameStyles, isFrameStyle } from './frame.js';
import { drawableText } from './glyphs.js';
import { isWatermarkStyle, type WatermarkStyle, watermarkStyles } from './watermark.js';

/** Text a template takes, each with its own length and line limits. */
export const templateText = {
  name: { label: 'name', chars: 32, lines: 1 },
  reward: { label: 'reward', chars: 40, lines: 1 },
  epitaph: { label: 'epitaph', chars: 120, lines: 3 },
  caption: { label: 'caption', chars: 80, lines: 2 },
} as const;
export type TemplateField = keyof typeof templateText;

/** The answer when every character of a template's text is outside the bundled fonts. */
export const undrawableText =
  "I can't draw those characters. Use Latin, Cyrillic or Greek letters, numbers or emoji.";

/**
 * A spoiler span, `||text||`, which may cross lines like Discord's. Known gap, kept on purpose:
 * escaped pipes (`\||x||`) and pipes in inline code (`` `||x||` ``) also match, though Discord
 * shows that text, so a template leaves out a little more than Discord hides. Telling them apart
 * needs Discord's markdown parser (`\\||x||` is an escaped backslash and a real spoiler), and a
 * regex that misreads one draws a real spoiler, so hiding too much is the safe side.
 */
const spoilerSpan = /\|\|[\s\S]+?\|\|/g;

/**
 * Sanitises a template's text like a caption (`sanitizeCaption`: mentions become names, invisible
 * characters go), then keeps only what the bundled fonts draw (`drawableText`). `||spoilers||` are
 * left out (the templates draw no spoiler boxes), so text that is all spoiler is empty. Empty stays
 * empty; one-line fields join their lines. Throws an `ImagingError` when it is over the field's
 * limit (counted with mentions as the names they show) or nothing of it can be drawn.
 */
export function sanitizeTemplateText(
  raw: string,
  field: TemplateField,
  names: MentionNames,
): string {
  const shown = raw.replace(spoilerSpan, ' ');
  if (shown.trim().length === 0) return '';
  let text: string;
  try {
    text = sanitizeCaption(shown, names);
  } catch (error) {
    if (error instanceof ImagingError && error.message === messages.emptyCaption) return '';
    throw error;
  }
  const limit = templateText[field];
  const lines = text.split('\n');
  text = limit.lines === 1 ? lines.join(' ') : lines.slice(0, limit.lines).join('\n');
  if ([...text].length > limit.chars) {
    // A mention counts as the name it shows, which can be longer than what was typed.
    const mentions = /<(?:@[!&]?|#)\d+>/.test(shown)
      ? ' (mentions count as the names they show)'
      : '';
    throw new ImagingError(`Keep the ${limit.label} under ${limit.chars} characters${mentions}.`);
  }
  const drawn = drawableText(text);
  if (drawn.length === 0) throw new ImagingError(undrawableText);
  return drawn;
}

/**
 * A display name for a template: one line, no invisible characters, only what the bundled fonts
 * draw (`drawableText`), cut to the name limit. Can be empty.
 */
export function cleanSubjectName(name: string): string {
  // Emoji sequences are cut before the joiners they hold are stripped.
  const flat = drawableText(name)
    .replace(/[^\P{Cc}]|\p{Cf}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...flat];
  if (chars.length <= templateText.name.chars) return flat;
  return `${chars
    .slice(0, templateText.name.chars - 1)
    .join('')
    .trimEnd()}…`;
}

const urlToken = /^<?(https?:\/\/[^\s<>]+)>?$/i;
const userToken = /^(?:<@!?(\d{17,20})>|(\d{17,20}))$/;

export interface TemplateSourceArgs {
  url?: string;
  userId?: string;
}

/**
 * Reads the leading words of a prefix command: at most one source (a link, or a mention or user
 * ID) and one word `pick` accepts (a style), in any order, then the rest as text (newlines kept),
 * from the first other word or a second style word on. A second source is a usage error.
 */
function leading<T extends string>(
  rest: string,
  pick: (word: string) => T | undefined,
): { url?: string; userId?: string; word?: T; text: string } | { error: 'usage' } {
  let remaining = rest.trim();
  let url: string | undefined;
  let userId: string | undefined;
  let word: T | undefined;
  for (;;) {
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(remaining);
    if (!match?.[1]) break;
    const token = match[1];
    const picked = pick(token.toLowerCase());
    const link = urlToken.exec(token)?.[1];
    const user = userToken.exec(token);
    if (picked !== undefined && word === undefined) {
      word = picked;
    } else if (link || user) {
      if (url !== undefined || userId !== undefined) return { error: 'usage' };
      if (link) url = link;
      else userId = user?.[1] ?? user?.[2];
    } else {
      break;
    }
    remaining = (match[2] ?? '').trim();
  }
  const out: { url?: string; userId?: string; word?: T; text: string } = { text: remaining };
  if (url !== undefined) out.url = url;
  if (userId !== undefined) out.userId = userId;
  if (word !== undefined) out.word = word;
  return out;
}

const source = (parsed: { url?: string; userId?: string }): TemplateSourceArgs => {
  const out: TemplateSourceArgs = {};
  if (parsed.url !== undefined) out.url = parsed.url;
  if (parsed.userId !== undefined) out.userId = parsed.userId;
  return out;
};

/**
 * `?wanted` and `?rip`: an optional source, then `[name] | <text>` (the reward or the epitaph).
 * Without a `|` all of the text is the second part; `name |` sets only the name.
 */
export function parseNamedTemplateArgs(
  rest: string,
): (TemplateSourceArgs & { name: string; text: string }) | { error: 'usage' } {
  const parsed = leading(rest, () => undefined);
  if ('error' in parsed) return parsed;
  const split = topBottomSplitIndex(parsed.text);
  const name = split === undefined ? '' : parsed.text.slice(0, split).trim();
  const text = (split === undefined ? parsed.text : parsed.text.slice(split + 1)).trim();
  return { ...source(parsed), name, text };
}

/** `?triggered` and `?jail`: nothing, or one link, mention or user ID. */
export function parseSourceOnlyArgs(rest: string): TemplateSourceArgs | { error: 'usage' } {
  const parsed = leading(rest, () => undefined);
  if ('error' in parsed) return parsed;
  if (parsed.text) return { error: 'usage' };
  return source(parsed);
}

/**
 * `?watermark <style> [source]`, or a style's own alias (`?ifunny`, passed as `invoked`), which
 * then takes no style. No text.
 */
export function parseWatermarkArgs(
  rest: string,
  invoked?: WatermarkStyle,
): (TemplateSourceArgs & { style: WatermarkStyle }) | { error: 'usage' } {
  const parsed = leading(rest, (word) => (isWatermarkStyle(word) ? word : undefined));
  if ('error' in parsed || parsed.text) return { error: 'usage' };
  if (invoked !== undefined && parsed.word !== undefined) return { error: 'usage' };
  const style = invoked ?? parsed.word;
  if (style === undefined) return { error: 'usage' };
  return { ...source(parsed), style };
}

/** `?frame <style> [source] [caption]`: the style and a source in any order, then the caption. */
export function parseFrameArgs(
  rest: string,
): (TemplateSourceArgs & { style: FrameStyle; caption: string }) | { error: 'usage' } {
  const parsed = leading(rest, (word) => (isFrameStyle(word) ? word : undefined));
  if ('error' in parsed || parsed.word === undefined) return { error: 'usage' };
  return { ...source(parsed), style: parsed.word, caption: parsed.text };
}

export function triggeredUsage(prefix: string): string {
  return `Usage: \`${prefix}triggered [@user | link]\`, or reply to a message with it (uses its image, or its author). With nothing it uses you. Or use \`/triggered\`.`;
}

export function jailUsage(prefix: string): string {
  return `Usage: \`${prefix}jail [@user | link]\`, or reply to a message with it (uses its image, or its author). With nothing it uses you. Or use \`/jail\`.`;
}

/** Said in the usage of a template that takes text after its source. */
const userIdNote = 'A leading 17-20 digit number is a user ID, not text.';

export function wantedUsage(prefix: string): string {
  return `Usage: \`${prefix}wanted [@user | link] [name |] [reward]\`, e.g. \`${prefix}wanted @someone 5 cookies\` or \`${prefix}wanted my cat | $1m\`. With no reward, a user's bounty is always the same. ${userIdNote} Or use \`/wanted\`.`;
}

export function ripUsage(prefix: string): string {
  return `Usage: \`${prefix}rip [@user | link] [name |] [epitaph]\`, e.g. \`${prefix}rip @someone died of cringe\`. ${userIdNote} Or use \`/rip\`.`;
}

export function watermarkUsage(prefix: string): string {
  return `Usage: \`${prefix}watermark <style> [@user | link]\`, or the style as the command (like \`${prefix}ifunny\`), with an image attached, as a reply, or on your avatar. Styles: ${watermarkStyles.join(', ')}. Or use \`/watermark\`.`;
}

export function frameUsage(prefix: string): string {
  return `Usage: \`${prefix}frame <style> [@user | link] [caption]\`, e.g. \`${prefix}frame polaroid best day ever\`. Styles: ${frameStyles.join(', ')}. ${userIdNote} Or use \`/frame\`.`;
}
