import type { Guild } from 'discord.js';
import { channelLimits } from './channel-actions.js';
import type { MemberAction } from './member-authority.js';
import { memberLimits, parseModerationUserId } from './member-inputs.js';
import type { ModerationOptions } from './options.js';

export type PrefixParse<T> = { ok: true; value: T } | { ok: false; error: string };

/** The arguments of a member moderation command, as staff typed them. */
export interface PrefixMemberArgs {
  /** The raw target token: a mention or a user ID. */
  target: string | undefined;
  /** The reason, or the note text, as the staff wrote it. */
  text: string | undefined;
  /** The duration, for a timeout or a timed ban. */
  duration: string | undefined;
  /** How many hours of messages a ban deletes. */
  deleteHours: number | undefined;
  /** Whether to DM the member, when staff set it. */
  notify: boolean | undefined;
  /** Whether the DM carries the reason, when staff set it. */
  includeReason: boolean | undefined;
  /** Whether a history shows only warnings that were not revoked. */
  activeWarnings: boolean | undefined;
  /** The case number, for a warning to revoke or a case to open. */
  caseNumber: number | undefined;
}

/** The arguments of a channel moderation command, as staff typed them. */
export interface PrefixChannelArgs {
  /** How many of the newest messages a purge checks. */
  count: number | undefined;
  /** The duration of a slowmode. */
  duration: string | undefined;
  /** The reason, as the staff wrote it. */
  reason: string | undefined;
  /** The author whose messages a purge deletes. */
  authorId: string | undefined;
  /** The channel the command acts on, when staff named one. */
  channelId: string | undefined;
}

/** The closing quote each opening quote needs. */
const quotePairs = new Map([
  ['"', '"'],
  ['“', '”'],
]);

/** A piece of a line and where it sits in it, quotes included. */
export interface PrefixToken {
  text: string;
  start: number;
  end: number;
}

/** Splits a line into tokens, keeping quoted text together and remembering where each sits. */
export function scanPrefix(text: string): PrefixToken[] {
  const tokens: PrefixToken[] = [];
  let current = '';
  let start = -1;
  let quote: string | undefined;
  const flush = (end: number) => {
    if (start >= 0 && current) tokens.push({ text: current, start, end });
    current = '';
    start = -1;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text.charAt(index);
    if (quote) {
      if (char === quote) quote = undefined;
      else current += char;
      continue;
    }
    if (/\s/u.test(char)) {
      flush(index);
      continue;
    }
    if (start < 0) start = index;
    const closing = quotePairs.get(char);
    if (closing) quote = closing;
    else current += char;
  }
  flush(text.length);
  return tokens;
}

/** Splits a line into tokens, keeping quoted text together. */
export function tokenizePrefix(text: string): string[] {
  return scanPrefix(text).map((token) => token.text);
}

/** The user ID a mention or a plain ID token names, or undefined when it names nobody. */
export function prefixUserId(token: string): string | undefined {
  const mention = /^<@!?(\d{15,22})>$/u.exec(token);
  const raw = mention?.[1] ?? token;
  return parseModerationUserId(raw);
}

/** The channel ID a channel mention names, or undefined when the token is not one. */
export function prefixChannelId(token: string | undefined): string | undefined {
  if (token === undefined) return undefined;
  const mention = /^<#(\d{15,22})>$/u.exec(token);
  return mention?.[1];
}

/** The flags a line may carry, and the value each one sets. */
const flags: Record<string, { key: string; value: boolean }> = {
  '--duration': { key: 'duration', value: true },
  '--delete-hours': { key: 'deleteHours', value: true },
  '--author': { key: 'authorId', value: true },
  '--channel': { key: 'channel', value: true },
  '--notify': { key: 'notify', value: false },
  '--no-notify': { key: 'notify', value: false },
  '--include-reason': { key: 'includeReason', value: false },
  '--no-include-reason': { key: 'includeReason', value: false },
  '--active-warnings': { key: 'activeWarnings', value: false },
};

type FlagValues = Record<string, string | boolean>;

/** The span of a line that a flag (and its value) took, so a reason can skip it. */
interface Cut {
  start: number;
  end: number;
}

/** The flags of a line, and the tokens that are not flags. */
function readFlags(
  tokens: PrefixToken[],
): PrefixParse<{ values: FlagValues; rest: PrefixToken[]; cuts: Cut[] }> {
  const values: FlagValues = {};
  const rest: PrefixToken[] = [];
  const cuts: Cut[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] as PrefixToken;
    const flag = flags[token.text];
    if (!flag) {
      rest.push(token);
      continue;
    }
    if (!flag.value) {
      values[flag.key] = !token.text.startsWith('--no-');
      cuts.push(token);
      continue;
    }
    const value = tokens[index + 1];
    if (value === undefined) return { ok: false, error: `\`${token.text}\` needs a value.` };
    values[flag.key] = value.text;
    cuts.push({ start: token.start, end: value.end });
    index++;
  }
  return { ok: true, value: { values, rest, cuts } };
}

/**
 * The reason that follows the first `skip` plain tokens, in the staff's own words: the line's own
 * text, with the flags cut out, so quotes and line breaks inside it survive. A reason that is
 * one quoted piece loses the quotes that wrapped it.
 */
function reasonText(
  raw: string,
  rest: PrefixToken[],
  skip: number,
  cuts: Cut[],
): string | undefined {
  const words = rest.slice(skip);
  const first = words[0];
  const last = words.at(-1);
  if (!first || !last) return undefined;
  if (words.length === 1) return first.text.trim() || undefined;
  const pieces: string[] = [];
  let cursor = first.start;
  for (const cut of cuts) {
    if (cut.start < first.start || cut.end > last.end) continue;
    pieces.push(raw.slice(cursor, cut.start));
    cursor = cut.end;
  }
  pieces.push(raw.slice(cursor, last.end));
  return (
    pieces
      .map((piece) => piece.trim())
      .filter(Boolean)
      .join(' ') || undefined
  );
}

/**
 * The arguments of a member moderation command: the target, then the action's own arguments, then
 * the reason. The reason keeps the staff's own words, so a quoted reason stays one piece of text.
 */
export function parsePrefixMember(
  action: MemberAction,
  raw: string,
): PrefixParse<PrefixMemberArgs> {
  const flags = readFlags(scanPrefix(raw));
  if (!flags.ok) return flags;
  const { values, rest, cuts } = flags.value;
  const args: PrefixMemberArgs = {
    target: rest[0]?.text,
    text: reasonText(raw, rest, 1, cuts),
    duration: typeof values.duration === 'string' ? values.duration : undefined,
    deleteHours: undefined,
    notify: typeof values.notify === 'boolean' ? values.notify : undefined,
    includeReason: typeof values.includeReason === 'boolean' ? values.includeReason : undefined,
    activeWarnings: typeof values.activeWarnings === 'boolean' ? values.activeWarnings : undefined,
    caseNumber: undefined,
  };
  if (values.deleteHours !== undefined) {
    const hours = Number(values.deleteHours);
    if (!memberLimits.deleteHourChoices.some((choice) => choice.value === hours)) {
      const choices = memberLimits.deleteHourChoices.map((choice) => choice.value).join(', ');
      return { ok: false, error: `\`--delete-hours\` must be one of ${choices}.` };
    }
    args.deleteHours = hours;
  }
  if (action === 'revoke-warning' || action === 'case') {
    const number = Number(rest[0]?.text);
    if (!rest[0] || !Number.isInteger(number) || number < 1) {
      return {
        ok: false,
        error:
          action === 'case'
            ? 'Give the number of the case to open.'
            : 'Give the number of the warning case to revoke.',
      };
    }
    args.caseNumber = number;
    args.target = undefined;
    args.text = reasonText(raw, rest, 1, cuts);
  }
  if (action === 'timeout' && args.duration === undefined) {
    // `?timeout <user> 30m <reason>`: the duration comes right after the member.
    args.duration = rest[1]?.text;
    args.text = reasonText(raw, rest, 2, cuts);
  }
  if (action !== 'case' && action !== 'revoke-warning' && args.target === undefined) {
    return { ok: false, error: 'Name the member to act on.' };
  }
  return { ok: true, value: args };
}

/** The arguments of a channel moderation command. */
export function parsePrefixChannel(
  action: 'purge' | 'slowmode' | 'lock' | 'unlock',
  raw: string,
): PrefixParse<PrefixChannelArgs> {
  const flags = readFlags(scanPrefix(raw));
  if (!flags.ok) return flags;
  const { values, rest, cuts } = flags.value;
  const args: PrefixChannelArgs = {
    count: undefined,
    duration: typeof values.duration === 'string' ? values.duration : undefined,
    reason: undefined,
    authorId: undefined,
    channelId: undefined,
  };
  // Where the reason starts: after the count or duration, and after a channel mention if given.
  let skip = 0;
  if (action === 'purge') {
    const count = Number(rest[0]?.text);
    if (!rest[0] || !Number.isInteger(count) || count < 1 || count > 100) {
      return { ok: false, error: 'Give how many messages to check: a number from 1 to 100.' };
    }
    args.count = count;
    skip = 1;
  }
  if (action === 'slowmode') {
    args.duration = rest[0]?.text;
    if (!args.duration) {
      return { ok: false, error: 'Give how slow: `off`, a number of seconds, or a duration.' };
    }
    skip = 1;
  }
  const named = prefixChannelId(rest[skip]?.text);
  if (named) skip++;
  args.channelId = named;
  if (typeof values.channel === 'string') {
    const channel = prefixChannelId(values.channel);
    if (!channel) return { ok: false, error: 'Give a channel mention after `--channel`.' };
    args.channelId = channel;
  }
  args.reason = reasonText(raw, rest, skip, cuts);
  if (args.reason && args.reason.length > channelLimits.maxReason) {
    return { ok: false, error: `Keep the reason under ${channelLimits.maxReason} characters.` };
  }
  if (typeof values.authorId === 'string') {
    const author = prefixUserId(values.authorId);
    if (!author) return { ok: false, error: 'Give a member to delete the messages of.' };
    args.authorId = author;
  }
  return { ok: true, value: args };
}

/** The actions whose slash form takes a user ID as well as a selected member. */
const byIdActions: readonly MemberAction[] = ['ban', 'unban', 'history', 'warn', 'note'];

/**
 * The options a member action reads, from what staff typed.
 *
 * A mention names a member. A bare user ID names someone who may have left, so it is only used as
 * a selection when the member is still in the server; otherwise it is the ID-only form, which
 * never DMs and never assumes the member is there.
 */
export async function prefixMemberOptions(
  guild: Guild,
  action: MemberAction,
  args: PrefixMemberArgs,
): Promise<PrefixParse<ModerationOptions>> {
  const target = args.target;
  let user: string | undefined;
  let userId: string | undefined;
  if (target !== undefined) {
    const id = prefixUserId(target);
    if (!id) {
      return {
        ok: false,
        error: 'Name a member with a mention, or give their user ID.',
      };
    }
    const mentioned = /^<@!?\d{15,22}>$/u.test(target);
    if (action === 'unban' || (byIdActions.includes(action) && !mentioned)) {
      const member = await guild.members.fetch(id).catch(() => null);
      userId = member ? undefined : id;
      user = member ? id : undefined;
    } else {
      user = id;
    }
  }
  const text = action === 'note' ? args.text : args.text;
  return {
    ok: true,
    value: {
      getUser: (name) => (name === 'user' && user ? { id: user } : null),
      getString: (name) => {
        switch (name) {
          case 'reason':
            return action === 'note' ? null : (text ?? null);
          case 'text':
            return action === 'note' ? (text ?? null) : null;
          case 'user-id':
            return userId ?? null;
          case 'duration':
            return args.duration ?? null;
          default:
            return null;
        }
      },
      getInteger: (name) => {
        if (name === 'delete-hours') return args.deleteHours ?? null;
        if (name === 'case') return args.caseNumber ?? null;
        if (name === 'id') return args.caseNumber ?? null;
        return null;
      },
      getBoolean: (name) => {
        if (name === 'notify') return args.notify ?? null;
        if (name === 'include-reason') return args.includeReason ?? null;
        if (name === 'active-warnings') return args.activeWarnings ?? null;
        return null;
      },
    },
  };
}
