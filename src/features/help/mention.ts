import { isTopicWord } from './topics.js';

const idPattern = /^\d{1,25}$/;

/**
 * What follows `help` in a message that starts with a mention of the bot ("@bot help me with this
 * code" gives "me with this code"), or undefined when the message is anything else. The framework
 * runs "@bot help ..." as the `help` command whatever comes after, so both the command and the AI
 * listener ask this to tell the command from a question.
 */
export function mentionHelpRest(content: string, botId: string): string | undefined {
  if (!idPattern.test(botId)) return undefined;
  const match = new RegExp(`^\\s*<@!?${botId}>\\s*help(?:\\s+([\\s\\S]*))?$`, 'i').exec(content);
  return match === null ? undefined : (match[1] ?? '').trim();
}

/**
 * Whether "@bot help <rest>" is the help command: nothing after it, or one word that is a help
 * topic. Anything else ("help me with this code") is a question for the AI.
 */
export function helpClaimsMention(rest: string): boolean {
  const text = rest.trim();
  if (text === '') return true;
  return !/\s/.test(text) && isTopicWord(text);
}
