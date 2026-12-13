import { parseCompoundDuration, splitDurationPrefix } from '../duration/index.js';
import { reminderDelayRules, reminderIntervalRules, reminderLimits } from './config.js';

/** The replies of `/remind` and `?remind` that tests assert on. */
export const remindMessages = {
  usage:
    'Start with when, then what: `?remind 2h stretch`, `?remind dm 1h30m read` (1 minute to 365 days). Also `?remind list` and `?remind cancel <number>`.',
  noText: 'Say what to remind you of after the time, like `?remind 2h stretch`.',
  blankText: 'Say what to remind you of: the text cannot be blank.',
  textTooLong: `Keep the reminder to ${reminderLimits.maxTextLength} characters.`,
  badId: 'Give the reminder number, like `?remind cancel 12` (see `/remind list`).',
  badDelay: 'Give the time like `10m`, `2h`, `1h30m` or `3d`, from 1 minute to 365 days.',
  badInterval: 'Give the repeat like `1h`, `1d` or `1w`, from 1 hour to 365 days.',
  intervalTooShort: 'A reminder repeats at most once an hour: use `every:1h` or longer.',
  channelWithoutBot:
    'Tincazz is not in this server, so it cannot post a reminder here. Use `where:dm` to get it by DM instead.',
  botCannotPost:
    'Tincazz cannot view or send messages in this channel. Get the reminder by DM instead (`where:dm` or `?remind dm`).',
  youCannotPost:
    'You cannot send messages in this channel, so the reminder cannot be posted here. Get it by DM instead (`where:dm` or `?remind dm`).',
  cap: `You already have ${reminderLimits.maxPendingPerUser} pending reminders. Cancel one with \`/remind cancel\` first.`,
  menuBotCannotPost:
    'Tincazz cannot view or send messages in this channel, so this reminder will come by DM.',
  menuYouCannotPost: 'You cannot send messages in this channel, so this reminder will come by DM.',
  listPointer: 'Your reminders are private: see them with `/remind list`.',
  listEmpty: 'You have no pending reminders. Set one with `/remind set`.',
  cancelled: (id: number) => `Cancelled #${id}.`,
  notYours: (id: number) => `No reminder #${id} of yours.`,
} as const;

export type RemindPrefix =
  | { kind: 'list' }
  | { kind: 'cancel'; id: number }
  | { kind: 'set'; where: 'dm' | 'channel'; delayMs: number; text: string }
  | { kind: 'error'; message: string };

const error = (message: string): RemindPrefix => ({ kind: 'error', message });

/**
 * The reminder's text, trimmed, or the reason it is refused. Its length counts code points, as
 * Discord counts a slash option's maximum length, so an emoji is one character.
 */
export function checkReminderText(
  text: string,
  form: 'prefix' | 'slash' = 'prefix',
): { text: string } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { error: form === 'slash' ? remindMessages.blankText : remindMessages.noText };
  }
  if (Array.from(trimmed).length > reminderLimits.maxTextLength) {
    return { error: remindMessages.textTooLong };
  }
  return { text: trimmed };
}

/**
 * Reads what follows `?remind`: `list`, `cancel <id>`, or an optional `dm`/`here`, a leading
 * duration (see `splitDurationPrefix`) and the text, which is required. Never throws.
 */
export function parseRemindPrefix(rest: string): RemindPrefix {
  const trimmed = rest.trim();
  const first = /^\S+/.exec(trimmed)?.[0] ?? '';
  const after = trimmed.slice(first.length).trim();
  const word = first.toLowerCase();
  if (word === 'list') return { kind: 'list' };
  if (word === 'cancel') {
    const id = /^\d{1,15}$/.test(after) ? Number(after) : 0;
    return id > 0 && Number.isSafeInteger(id)
      ? { kind: 'cancel', id }
      : error(remindMessages.badId);
  }
  const where = word === 'dm' ? 'dm' : 'channel';
  const timed = word === 'dm' || word === 'here' ? after : trimmed;
  const split = splitDurationPrefix(timed, reminderDelayRules);
  if (!split) return error(remindMessages.usage);
  const text = checkReminderText(split.rest);
  if ('error' in text) return error(text.error);
  return { kind: 'set', where, delayMs: split.ms, text: text.text };
}

/** The `in` of `/remind set`, or the reason it is refused. */
export function parseReminderDelay(text: string): { ms: number } | { error: string } {
  const ms = parseCompoundDuration(text, reminderDelayRules);
  return ms === null ? { error: remindMessages.badDelay } : { ms };
}

/** The `every` of `/remind set`, or the reason it is refused (a repeat under the minimum apart). */
export function parseReminderInterval(text: string): { ms: number } | { error: string } {
  const ms = parseCompoundDuration(text, reminderIntervalRules);
  if (ms !== null) return { ms };
  const any = parseCompoundDuration(text, { ...reminderIntervalRules, minMs: 0 });
  return {
    error:
      any !== null && any < reminderLimits.minIntervalMs
        ? remindMessages.intervalTooShort
        : remindMessages.badInterval,
  };
}

/**
 * Where a new reminder goes. Without a request: the channel in a server with the bot, else a DM.
 * A channel is refused outside a server with the bot; a DM never stores a server or channel.
 */
export function chooseTarget(ctx: {
  inBotGuild: boolean;
  guildId: string | null;
  channelId: string | null;
  requested: 'dm' | 'channel' | null;
}):
  | { target: 'dm' | 'channel'; guildId: string | null; channelId: string | null }
  | { error: string } {
  const inChannel = ctx.inBotGuild && ctx.guildId !== null && ctx.channelId !== null;
  const wanted = ctx.requested ?? (inChannel ? 'channel' : 'dm');
  if (wanted === 'dm') return { target: 'dm', guildId: null, channelId: null };
  if (!inChannel) return { error: remindMessages.channelWithoutBot };
  return { target: 'channel', guildId: ctx.guildId, channelId: ctx.channelId };
}

/** A message's jump link; `@me` for a message outside a server (a DM or group DM). */
export function messageLink(guildId: string | null, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId ?? '@me'}/${channelId}/${messageId}`;
}
