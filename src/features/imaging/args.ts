import { limits } from './config.js';
import {
  type EffectValue,
  paramName,
  parseEffectValue,
  shownInput,
  valueTextOf,
} from './effect-params.js';
import {
  type EffectName,
  effectInfo,
  effectNames,
  effectParam,
  isEffectName,
  resolveEffectName,
} from './effect-registry.js';
import { parseMessageLink } from './links.js';
import { maxPipeSteps, type PipeStep } from './pipe.js';
import { parsePipeChain, pipeSegments, pipeSeparator, pipeSeparators } from './pipe-args.js';
import { isQuoteThemeName, type QuoteThemeName, quoteThemeNames } from './quote-themes.js';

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

export interface QuoteArgs {
  link?: string;
  theme?: QuoteThemeName;
  /** how many messages of the reply chain, the quoted one included (2 or more) */
  chain?: number;
}

const themeToken = /^theme[:=](.+)$/i;
const chainToken = /^chain(?:[:=](\d+))?$/i;

/**
 * Parses the words after `?quote`, in any order, each at most once: one message link or ID (none:
 * quote the replied-to message), a theme (`sunset` or `theme:sunset`) and `chain` (as many
 * messages of the reply chain as allowed) or `chain:<2-5>`. Anything else, free text included, is
 * a usage error: only real messages are quoted, so no text can be put in someone's mouth.
 */
export function parseQuoteArgs(rest: string): QuoteArgs | { error: 'usage' } {
  const args: QuoteArgs = {};
  for (const token of rest.split(/\s+/).filter((t) => t.length > 0)) {
    const lower = token.toLowerCase();
    const theme = themeToken.exec(lower)?.[1] ?? lower;
    const chain = chainToken.exec(lower);
    if (isQuoteThemeName(theme)) {
      if (args.theme) return { error: 'usage' };
      args.theme = theme;
    } else if (chain) {
      if (args.chain !== undefined) return { error: 'usage' };
      const count = chain[1] === undefined ? limits.quoteChainMessages : Number(chain[1]);
      if (!(count >= 2 && count <= limits.quoteChainMessages)) return { error: 'usage' };
      args.chain = count;
    } else if (parseMessageLink(token)) {
      if (args.link !== undefined) return { error: 'usage' };
      args.link = token;
    } else {
      return { error: 'usage' };
    }
  }
  return args;
}

export interface EffectArgs {
  effect: EffectName;
  /** the parsed parameter, when one was given (the effect's default is used otherwise) */
  value?: EffectValue;
  url?: string;
  userId?: string;
}

/** Why `?effect` words did not parse: bad words, or a bad value for the effect's parameter. */
export type EffectArgsError =
  | { error: 'usage' }
  | { error: 'value'; effect: EffectName; message: string };

/**
 * Parses the words after `?effect` (an effect name, then an optional link or user, in any order) or
 * after an effect's own alias such as `?deepfry`, which is passed as `invoked` and then takes no
 * effect name. An effect with a parameter reads its value from the first word after its name that
 * is not a link or a user (a mention or a 17-20 digit ID): `?tint red <link>`, `?tint <link> red`.
 * Without such a word the default is used. A repeated kind, an unknown word or no effect at all is
 * a usage error; a word that is not a valid value is a value error naming the accepted values.
 */
export function parseEffectArgs(rest: string, invoked?: EffectName): EffectArgs | EffectArgsError {
  let effect = invoked;
  let value: EffectValue | undefined;
  let url: string | undefined;
  let userId: string | undefined;

  for (const token of rest.split(/\s+/).filter((t) => t.length > 0)) {
    const lower = token.toLowerCase();
    const urlMatch = urlToken.exec(token);
    const userMatch = userToken.exec(token);
    const param = effect && value === undefined ? effectParam(effect) : undefined;
    if (urlMatch?.[1]) {
      if (url) return { error: 'usage' };
      url = urlMatch[1];
    } else if (userMatch) {
      if (userId) return { error: 'usage' };
      userId = userMatch[1] ?? userMatch[2];
    } else if (effect && param) {
      const parsed = parseEffectValue(param, token);
      if ('error' in parsed) return { error: 'value', effect, message: parsed.error };
      value = parsed.value;
    } else if (isEffectName(lower)) {
      if (effect) return { error: 'usage' };
      effect = lower;
    } else {
      return { error: 'usage' };
    }
  }

  if (!effect) return { error: 'usage' };
  const args: EffectArgs = { effect };
  if (value) args.value = value;
  if (url) args.url = url;
  if (userId) args.userId = userId;
  return args;
}

/**
 * Checks `/effect`'s options (never trusting autocomplete): the effect (`resolveEffectName`: a
 * name, a label or a choice name as shown), and the optional value text for its parameter (a
 * suggestion's name as shown works too). Errors are whole sentences for a private reply.
 */
export function parseEffectOptions(
  effectText: string,
  valueText: string | null,
): { effect: EffectName; value?: EffectValue } | { error: string } {
  const name = resolveEffectName(effectText);
  if (!name) {
    return {
      error: `There is no effect called \`${shownInput(effectText)}\`. Pick one from the list.`,
    };
  }
  const text = valueText?.trim() ?? '';
  if (!text) return { effect: name };
  const param = effectParam(name);
  if (!param) {
    return {
      error: `${effectInfo[name].label} takes no value. Leave \`value\` empty.`,
    };
  }
  const parsed = parseEffectValue(param, valueTextOf(text));
  return 'error' in parsed ? parsed : { effect: name, value: parsed.value };
}

export interface PipeArgs {
  steps: PipeStep[];
  url?: string;
  userId?: string;
}

/** A wrapped link or a mention in `?pipe`'s text: its `>` is never a separator. */
const pipeMarkup = /<(https?:\/\/[^\s<>]+)>|<@!?(\d{17,20})>/gi;
/** A word split on the step separators, which are kept (every other part). */
const separatedParts = new RegExp(`(${pipeSeparators.source})`);
const bareLink = /^<?(https?:\/\/[^\s<>]+)$/i;
const bareUser = /^\d{17,20}$/;
/** The first word of every effect's name and label (`deepfry`, `deep`, `flip`...), lower case. */
const stepWords = new Set(
  effectNames.flatMap((name) => [name, effectInfo[name].label.toLowerCase().split(' ')[0] ?? '']),
);

/**
 * Whether `part` of a word, after a `,` or `|` that follows a bare link, starts something else: a
 * step, a link or a user ID. Otherwise the `,` or `|` and `part` belong to the link
 * (`https://...?ex=1,2`; a proxied link can have them), as for the other commands.
 */
function startsOther(part: string): boolean {
  return stepWords.has(part.toLowerCase()) || bareLink.test(part) || bareUser.test(part);
}

/**
 * Parses the text after `?pipe`: the pipe (`deepfry > swirl 5 > speed`, see `parsePipeChain`)
 * with an optional link or user anywhere in it, glued to a separator or not
 * (`deepfry><@id>`, `deepfry,https://...`). Wrapped links and mentions are taken out first, so
 * their `>` is not a separator; then a bare link or a 17-20 digit user ID between spaces or
 * separators. No effect at all, or a repeated source, is a usage error; a step that does not
 * parse is a `step` error with its sentence.
 */
export function parsePipeArgs(
  rest: string,
): PipeArgs | { error: 'usage' } | { error: 'step'; message: string } {
  let url: string | undefined;
  let userId: string | undefined;
  let repeated = false;
  const takeUrl = (link: string) => {
    repeated ||= url !== undefined;
    url = link;
  };
  const takeUser = (id: string) => {
    repeated ||= userId !== undefined;
    userId = id;
  };
  const unwrapped = rest.replace(pipeMarkup, (_, link?: string, id?: string) => {
    if (link) takeUrl(link);
    else if (id) takeUser(id);
    return ' ';
  });
  const words = unwrapped.split(/\s+/).map((word) => {
    const parts = word.split(separatedParts);
    const kept: string[] = [];
    for (let at = 0; at < parts.length; at += 2) {
      const part = parts[at] ?? '';
      let link = bareLink.exec(part)?.[1];
      if (link) {
        for (; ; at += 2) {
          const separator = parts[at + 1];
          const next = parts[at + 2];
          if ((separator !== ',' && separator !== '|') || !next || startsOther(next)) break;
          link += separator + next;
        }
        takeUrl(link);
        kept.push(' ');
      } else if (bareUser.test(part)) {
        takeUser(part);
        kept.push(' ');
      } else {
        kept.push(part);
      }
      if (at + 1 < parts.length) kept.push(parts[at + 1] ?? '');
    }
    return kept.join('');
  });
  const text = words.join(' ');
  if (repeated) return { error: 'usage' };
  if (pipeSegments(text).every((segment) => segment.length === 0)) return { error: 'usage' };
  const parsed = parsePipeChain(text);
  if ('error' in parsed) return { error: 'step', message: parsed.error };
  const args: PipeArgs = { steps: parsed.steps };
  if (url) args.url = url;
  if (userId) args.userId = userId;
  return args;
}

/** A `||spoiler||` span, matched as `sanitizeCaption` matches it. */
const spoilerSpan = /\|\|[\s\S]+?\|\|/g;
/** A lone `|`: not part of a `||` marker. */
const lonePipe = /(?<!\|)\|(?!\|)/g;

/**
 * Index of the `|` that splits the top line from the bottom one: the first lone `|` outside every
 * `||spoiler||` span, so a pipe inside a spoiler never cuts it in two (and leaves it unhidden).
 */
export function topBottomSplitIndex(text: string): number | undefined {
  const spans = [...text.matchAll(spoilerSpan)].map((m) => [m.index, m.index + m[0].length]);
  for (const match of text.matchAll(lonePipe)) {
    if (!spans.some(([start = 0, end = 0]) => match.index >= start && match.index < end)) {
      return match.index;
    }
  }
  return undefined;
}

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
  const split = topBottomSplitIndex(text);
  const top = (split === undefined ? text : text.slice(0, split)).trim();
  const bottom = split === undefined ? '' : text.slice(split + 1).trim();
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
/**
 * Whether a prefix command was invoked by mentioning the bot (`@Tincazz pet ...`) rather than with
 * the text prefix. Image commands ignore those: their arguments only parse after the text prefix,
 * and words like `pet`, `meme` or `reverse` usually start a question for AI chat.
 */
export function mentionPrefixed(prefix: unknown): boolean {
  return typeof prefix === 'string' && /^<@[!&]?\d+>$/.test(prefix);
}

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
  const valued = effectNames.flatMap((name) => {
    const param = effectParam(name);
    return param ? [`\`${prefix}${name} [${paramName(param)}]\``] : [];
  });
  const values = valued.length > 0 ? ` Some take a value first: ${valued.join(', ')}.` : '';
  return `Usage: \`${prefix}effect <effect> [value] [link | @user]\`, or the effect as the command (like \`${prefix}deepfry\` or \`${prefix}tint blue\`), with an image attached or as a reply to one. Effects: ${effectNames.join(', ')}.${values} Or use \`/effect\`.`;
}

export function pipeUsage(prefix: string): string {
  const sep = ` ${pipeSeparator} `;
  return `Usage: \`${prefix}pipe <effect> [value]${sep}<effect> [value]${sep}... [link | @user]\` chains up to ${maxPipeSteps} effects, each changing what the one before made, like \`${prefix}pipe deepfry${sep}swirl 5${sep}speed\`, with an image attached or as a reply to one. The effects and their values are \`${prefix}effect\`'s (\`${prefix}help effects\`). Or use \`/pipe\`.`;
}

/** A bad step of `?pipe`: its error, then an example. */
export function pipeStepUsage(prefix: string, message: string): string {
  const sep = ` ${pipeSeparator} `;
  return `${message} Like \`${prefix}pipe deepfry${sep}swirl 5${sep}speed\`.`;
}

/** A bad value for `effect`'s parameter: the parse error, then an example with a good one. */
export function effectValueUsage(prefix: string, effect: EffectName, message: string): string {
  const param = effectParam(effect);
  const example = param?.kind === 'colour' ? 'blue' : String(param?.default ?? '');
  return `${message} Like \`${prefix}${effect} ${example}\`, or leave it out for the default.`;
}

export function motivateUsage(prefix: string): string {
  return `Usage: \`${prefix}motivate [link] <title> | <line under it>\` (the second line is optional), with an image attached or as a reply to one. Or use \`/motivate\`.`;
}

export function memeUsage(prefix: string): string {
  return `Usage: \`${prefix}meme [link] <top text> | <bottom text>\` (either side can be empty, like \`${prefix}meme | bottom only\`), with an image attached or as a reply to one. Or use \`/meme\`.`;
}

export function handUsage(prefix: string): string {
  return `Usage: \`${prefix}hand [@user | link]\`, or reply to a message with it (pats its image, or its author when it has none). Or use \`/hand\`.`;
}

export function petpetUsage(prefix: string): string {
  return `Usage: \`${prefix}petpet [@user | link]\` (or \`${prefix}pet\`, \`${prefix}pat\`), or reply to a message with it (pets its image, or its author when it has none). Or use \`/petpet\`, or right-click a user > Apps > Pet.`;
}

export function quoteUsage(prefix: string): string {
  return `Usage: reply to a message with \`${prefix}quote\`, or \`${prefix}quote <message link or ID>\`. Add a theme (${quoteThemeNames.map((name) => `\`${name}\``).join(', ')}) and \`chain\` (or \`chain:2\` to \`chain:${limits.quoteChainMessages}\`) to quote the messages it replies to too. Or use \`/quote\`, or right-click a message > Apps > Quote message.`;
}
