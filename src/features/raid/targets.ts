import { parseModerationUserId } from '../moderation/member-inputs.js';

export interface RaidTargets {
  /** Each user once, in the order they were pasted. */
  ids: string[];
  /** How many entries repeated an earlier user. */
  duplicates: number;
  /** Every distinct entry that is not a user ID or a user mention, as typed. */
  invalid: string[];
}

/** Reads a pasted list of user IDs and mentions, split on spaces, commas and line breaks. */
export function parseRaidTargets(text: string): RaidTargets {
  const ids = new Set<string>();
  const invalid = new Set<string>();
  let duplicates = 0;
  // Mentions can be pasted side by side without a space.
  for (const token of text.replaceAll('><', '> <').split(/[\s,]+/u)) {
    if (token === '') continue;
    const id = parseModerationUserId(/^<@!?(\d+)>$/u.exec(token)?.[1] ?? token);
    if (id === undefined) invalid.add(token);
    else if (ids.has(id)) duplicates++;
    else ids.add(id);
  }
  return { ids: [...ids], duplicates, invalid: [...invalid] };
}
