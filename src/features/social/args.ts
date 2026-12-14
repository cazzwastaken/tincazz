import { type ActionName, actionNames, isActionName } from './actions.js';

/** A mention (`<@id>` / `<@!id>`) or a bare user ID. */
const userToken = /^(?:<@!?(\d{17,20})>|(\d{17,20}))$/;

/**
 * Parses the words after a social prefix command (`?ship`, `?hug`...): up to `max` user mentions
 * or IDs, nothing else. Repeats are kept (shipping someone with themselves is allowed).
 */
export function parseUserArgs(
  rest: string,
  max: number,
): { userIds: string[] } | { error: 'usage' } {
  const tokens = rest.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length > max) return { error: 'usage' };
  const userIds: string[] = [];
  for (const token of tokens) {
    const match = userToken.exec(token);
    const id = match?.[1] ?? match?.[2];
    if (!id) return { error: 'usage' };
    userIds.push(id);
  }
  return { userIds };
}

export function shipUsage(prefix: string): string {
  return `Usage: \`${prefix}ship @user [@user]\` (or reply to someone with \`${prefix}ship\`): one user ships them with you, two ship them with each other. Or use \`/ship\`, or right-click a user > Apps > Ship.`;
}

/**
 * Parses a social action prefix command. Invoked as an action alias (`?hug @user`) the words are
 * the target; invoked as `?act`, the first word names the action. At most one target.
 */
export function parseActArgs(
  invoked: string,
  rest: string,
):
  | { action: ActionName; userId?: string }
  | { stats: true; userIds: string[] }
  | { error: 'usage' } {
  let action: ActionName;
  let words = rest;
  const lower = invoked.toLowerCase();
  if (isActionName(lower)) {
    action = lower;
  } else {
    const match = /^\s*(\S+)([\s\S]*)$/.exec(rest);
    const first = match?.[1]?.toLowerCase() ?? '';
    // `?act stats [@user] [@user]`: the counts between two members.
    if (first === 'stats') {
      const users = parseUserArgs(match?.[2] ?? '', 2);
      return 'error' in users ? users : { stats: true, userIds: users.userIds };
    }
    if (!isActionName(first)) return { error: 'usage' };
    action = first;
    words = match?.[2] ?? '';
  }
  const parsed = parseUserArgs(words, 1);
  if ('error' in parsed) return parsed;
  const [userId] = parsed.userIds;
  return userId === undefined ? { action } : { action, userId };
}

export function actUsage(prefix: string): string {
  const aliases = actionNames.map((name) => `\`${prefix}${name}\``).join(', ');
  return `Usage: \`${prefix}<action> @user\` (or reply to someone with it): ${aliases}. Or \`${prefix}act <action> @user\`, or \`/act\`. \`${prefix}act stats @user\` shows the counts between you.`;
}
