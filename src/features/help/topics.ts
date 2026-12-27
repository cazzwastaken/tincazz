import type { HelpTopic } from './page.js';
import { topic as aichat } from './pages/aichat.js';
import { topic as coins } from './pages/coins.js';
import { topic as effects } from './pages/effects.js';
import { topic as flipdice } from './pages/flipdice.js';
import { topic as gamba } from './pages/gamba.js';
import { topic as games } from './pages/games.js';
import { topic as giveaways } from './pages/giveaways.js';
import { topic as halloffame } from './pages/halloffame.js';
import { topic as images } from './pages/images.js';
import { topic as moderation } from './pages/moderation.js';
import { topic as protection } from './pages/protection.js';
import { topic as reminders } from './pages/reminders.js';
import { topic as setup } from './pages/setup.js';
import { topic as social } from './pages/social.js';
import { topic as templates } from './pages/templates.js';
import { topic as tickets } from './pages/tickets.js';

/**
 * The registry: every topic in menu order. A key is the page's name in custom IDs and the
 * `/help topic:` choices, so do not rename one.
 */
export const helpTopics = {
  games,
  images,
  effects,
  social,
  templates,
  coins,
  gamba,
  flipdice,
  giveaways,
  halloffame,
  reminders,
  tickets,
  setup,
  moderation,
  protection,
  aichat,
} satisfies Record<string, HelpTopic>;

export type HelpPage = 'home' | keyof typeof helpTopics;

/** The pages the select menu jumps to (everything but the home page). */
export const topicPages = Object.keys(helpTopics) as (keyof typeof helpTopics)[];

export const helpPages: readonly HelpPage[] = ['home', ...topicPages];

export function isHelpPage(value: string): value is HelpPage {
  return (helpPages as readonly string[]).includes(value);
}

const aliasPairs: [word: string, page: HelpPage][] = [
  ['home', 'home'],
  ...topicPages.flatMap((page) =>
    [page, ...helpTopics[page].aliases].map((word): [string, HelpPage] => [word, page]),
  ),
];
const pageOf = new Map(aliasPairs);

/** Every word `parseTopic` maps to a page, `home` included.. */
export const topicAliases: readonly string[] = aliasPairs.map(([word]) => word);

const topicKey = (input: string) =>
  input
    .trim()
    .toLowerCase()
    .replace(/^[/?!.]+/, '');

/** Whether one word names a help page (or an alias of one), as `parseTopic` would read it. */
export function isTopicWord(input: string): boolean {
  return pageOf.has(topicKey(input));
}

/** A forgiving topic lookup for `?help <topic>`; anything unknown opens the home page. */
export function parseTopic(input: string | undefined): HelpPage {
  return pageOf.get(topicKey(input ?? '')) ?? 'home';
}
