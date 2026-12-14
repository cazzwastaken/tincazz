import { aiChat } from './config.js';

const idPattern = /^\d{1,25}$/;

function mentionRegExp(botId: string, flags = 'g') {
  if (!idPattern.test(botId)) throw new Error('not a user ID');
  return new RegExp(`<@!?${botId}>`, flags);
}

/** Cuts text to `max` Unicode code points, never splitting a surrogate pair. */
export function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/**
 * The question in a message that @-mentions the bot directly, or undefined. A mention is the
 * literal `<@id>` in the content, so `@everyone`, role mentions and the ping of a reply never
 * count. Every mention is removed, and the rest is trimmed and cut to the question limit.
 */
export function parseQuestion(content: string, botId: string): string | undefined {
  const pattern = mentionRegExp(botId);
  if (!pattern.test(content)) return undefined;
  let rest = content;
  // Repeat so that removing one mention cannot leave another one behind.
  for (let previous = ''; previous !== rest; ) {
    previous = rest;
    rest = rest.replace(pattern, ' ');
  }
  const question = truncateChars(rest.trim(), aiChat.maxQuestionChars).trimEnd();
  return question === '' ? undefined : question;
}

/** Whether the content has a literal mention of the bot, whatever else it says. */
export function isMentioned(content: string, botId: string): boolean {
  return mentionRegExp(botId, '').test(content);
}

/** Whether the message starts with a direct mention of the bot ("@bot ..."). */
export function startsWithMention(content: string, botId: string): boolean {
  mentionRegExp(botId); // validates the ID before it is put into a pattern
  return new RegExp(`^\\s*<@!?${botId}>`).test(content);
}

/**
 * The first word after a mention the message starts with. The framework treats "@bot help" as
 * the prefix command `help`, so the listener leaves that to it.
 */
export function leadingCommandWord(content: string, botId: string): string | undefined {
  mentionRegExp(botId); // validates the ID before it is put into a pattern
  return new RegExp(`^\\s*<@!?${botId}>\\s*(\\S+)`).exec(content)?.[1];
}
