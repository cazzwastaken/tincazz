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
