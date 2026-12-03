import { container } from '@sapphire/framework';

export const outcomeKeys = [
  'head',
  'cry',
  'grr',
  'nails',
  'raa',
  'spooked',
  'python',
  'cpp',
] as const;

export type OutcomeKey = (typeof outcomeKeys)[number];

export interface GambaOutcome {
  key: OutcomeKey;
  /** Name of the application emoji to show, matched ignoring case. */
  emojiName: string;
  /** Shown while no application emoji of that name is loaded. */
  fallback: string;
  weight: number;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Markup of the application emojis found at startup, by outcome. */
    gambaEmojis?: Map<OutcomeKey, string>;
  }
}

// Weights sum to 21: six yt emojis at 3 each, python at 2, cpp at 1.
export const gambaOutcomes: readonly GambaOutcome[] = [
  { key: 'head', emojiName: 'gamba4head', fallback: '🤕', weight: 3 },
  { key: 'cry', emojiName: 'gambaCry', fallback: '😭', weight: 3 },
  { key: 'grr', emojiName: 'gambaGrr', fallback: '😠', weight: 3 },
  { key: 'nails', emojiName: 'gambaNails', fallback: '💅', weight: 3 },
  { key: 'raa', emojiName: 'gambaRaa', fallback: '🦖', weight: 3 },
  { key: 'spooked', emojiName: 'gambaSpooked', fallback: '👻', weight: 3 },
  { key: 'python', emojiName: 'python', fallback: '🐍', weight: 2 },
  { key: 'cpp', emojiName: 'cpp', fallback: '💎', weight: 1 },
];

export function outcomeEmoji(key: OutcomeKey): string {
  const outcome = gambaOutcomes.find((candidate) => candidate.key === key);
  if (!outcome) {
    throw new Error(`Unknown outcome key: ${key}`);
  }
  return container.gambaEmojis?.get(key) ?? outcome.fallback;
}
