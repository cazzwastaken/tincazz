import type { BetLimits } from '../gamba/bet.js';
import { coins } from '../ui/index.js';

/** What a page shows: a title and its sections, one text block each. */
export interface HelpPageContent {
  title: string;
  body: string[];
}

/** One topic of `/help`: everything about it lives in its file in `pages/`. */
export interface HelpTopic {
  emoji: string;
  label: string;
  /** Shown under the option in the select menu (max 100 characters). */
  description: string;
  /** Its text on the home page. */
  summary: (prefix: string) => string;
  /** Words that open it with `?help <word>`, besides its key in `helpTopics`. */
  aliases: readonly string[];
  page: (prefix: string) => HelpPageContent;
}

export const betRange = ({ minBet, maxBet, defaultBet }: BetLimits) =>
  `${coins(minBet)} to ${coins(maxBet)} (${coins(defaultBet)} if you leave it out)`;

/** A payout multiplier from basis points: 20,000 -> `2x`, 59,400 -> `5.94x`. */
export const times = (bps: number) => `${Number((bps / 10_000).toFixed(2))}x`;

export const minutes = (ms: number) => ms / 60_000;
export const seconds = (ms: number) => ms / 1000;

export const betNote = 'Bets can be a number, `all`, `half` or `2.5k`.';

/** `a`, `a and b`, `a, b and c`. */
export function andList(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}
