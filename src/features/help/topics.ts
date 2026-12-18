import { effectNames } from '../imaging/effect-registry.js';
import { actionNames } from '../social/actions.js';

export const helpPages = [
  'home',
  'games',
  'images',
  'effects',
  'social',
  'templates',
  'coins',
  'gamba',
  'flipdice',
  'giveaways',
  'halloffame',
  'reminders',
  'tickets',
  'setup',
  'moderation',
  'aichat',
] as const;
export type HelpPage = (typeof helpPages)[number];

export function isHelpPage(value: string): value is HelpPage {
  return (helpPages as readonly string[]).includes(value);
}

/** The pages the select menu jumps to (everything but the home page). */
export const topicPages = helpPages.filter((page) => page !== 'home') as Exclude<
  HelpPage,
  'home'
>[];

export interface TopicInfo {
  emoji: string;
  label: string;
  /** Shown under the option in the select menu (max 100 characters). */
  description: string;
}

export const topicInfo: Record<Exclude<HelpPage, 'home'>, TopicInfo> = {
  games: { emoji: '🎰', label: 'Games', description: 'Gamba, coinflip and dice at a glance' },
  images: {
    emoji: '🖼️',
    label: 'Images',
    description: 'Bubbles, captions, memes, effects, petpet, quotes, greentext, avatars, GIFs',
  },
  effects: {
    emoji: '✨',
    label: 'Effects',
    description: 'Every image effect by family, the values some take, and chaining them',
  },
  social: {
    emoji: '💞',
    label: 'Social',
    description: 'Ship two people, or hug, kiss, slap, bonk and more as a GIF',
  },
  templates: {
    emoji: '🪧',
    label: 'Avatar templates',
    description: 'Triggered, wanted posters, jail, RIP, parody watermarks and frames',
  },
  coins: {
    emoji: '🪙',
    label: 'Coins',
    description: 'Daily, collect, bailout and where you stand',
  },
  gamba: { emoji: '🍒', label: 'Gamba', description: 'The payout table, the pot and the jackpot' },
  flipdice: {
    emoji: '🎲',
    label: 'Coinflip & dice',
    description: 'Modes, calls, payouts and rake',
  },
  giveaways: {
    emoji: '🎁',
    label: 'Giveaways',
    description: 'Enter, host and find current giveaways',
  },
  halloffame: {
    emoji: '🏛️',
    label: 'Hall of Fame',
    description: 'Messages many people reacted to, kept in one channel',
  },
  reminders: {
    emoji: '⏰',
    label: 'Reminders',
    description: 'Set, repeat, snooze and cancel personal reminders',
  },
  tickets: {
    emoji: '🎫',
    label: 'Tickets',
    description: 'Open a private ticket with the staff, handle one, or set up ticket panels',
  },
  setup: {
    emoji: '🧭',
    label: 'Setup',
    description: 'The welcome card, /setup step by step, /settings show and the bot permissions',
  },
  moderation: {
    emoji: '🛡️',
    label: 'Moderation',
    description: 'Staff actions, case history, appeals, channel controls, the join gate and logs',
  },
  aichat: {
    emoji: '💬',
    label: 'AI chat',
    description: 'Mention the bot with a question for a short answer',
  },
};

// Every effect name opens the effects page and every action name the social page (each is also a
// prefix command). The handwritten aliases come after, so they win a clash; an effect or action
// name must not clash (a test checks it).
const aliases: Record<string, HelpPage> = {
  ...Object.fromEntries(effectNames.map((name) => [name, 'effects'])),
  ...Object.fromEntries(actionNames.map((name) => [name, 'social'])),
  home: 'home',
  games: 'games',
  game: 'games',
  images: 'images',
  image: 'images',
  bubble: 'images',
  caption: 'images',
  quote: 'images',
  greentext: 'images',
  gt: 'images',
  gif: 'images',
  avatar: 'images',
  av: 'images',
  effect: 'effects',
  effects: 'effects',
  pipe: 'effects',
  chain: 'effects',
  motivate: 'images',
  meme: 'images',
  petpet: 'images',
  pet: 'images',
  pat: 'images',
  hand: 'images',
  social: 'social',
  ship: 'social',
  love: 'social',
  act: 'social',
  action: 'social',
  actions: 'social',
  templates: 'templates',
  template: 'templates',
  triggered: 'templates',
  trigger: 'templates',
  wanted: 'templates',
  jail: 'templates',
  rip: 'templates',
  watermark: 'templates',
  watermarks: 'templates',
  ifunny: 'templates',
  hypercam: 'templates',
  bandicam: 'templates',
  shutterstock: 'templates',
  imgflip: 'templates',
  frame: 'templates',
  frames: 'templates',
  painting: 'templates',
  polaroid: 'templates',
  tv: 'templates',
  coins: 'coins',
  coin: 'coins',
  economy: 'coins',
  daily: 'coins',
  collect: 'coins',
  bailout: 'coins',
  balance: 'coins',
  bal: 'coins',
  eco: 'coins',
  stats: 'coins',
  rank: 'coins',
  profile: 'coins',
  leaderboard: 'coins',
  lb: 'coins',
  top: 'coins',
  gamba: 'gamba',
  pot: 'gamba',
  jackpot: 'gamba',
  coinflip: 'flipdice',
  cf: 'flipdice',
  flip: 'flipdice',
  dice: 'flipdice',
  roll: 'flipdice',
  flipdice: 'flipdice',
  giveaway: 'giveaways',
  giveaways: 'giveaways',
  halloffame: 'halloffame',
  'hall-of-fame': 'halloffame',
  hof: 'halloffame',
  hall: 'halloffame',
  fame: 'halloffame',
  starboard: 'halloffame',
  star: 'halloffame',
  reminders: 'reminders',
  remind: 'reminders',
  reminder: 'reminders',
  moderation: 'moderation',
  mod: 'moderation',
  warn: 'moderation',
  ban: 'moderation',
  purge: 'moderation',
  cases: 'moderation',
  logs: 'moderation',
  gate: 'moderation',
  appeal: 'moderation',
  appeals: 'moderation',
  antinuke: 'moderation',
  nuke: 'moderation',
  verify: 'moderation',
  verification: 'moderation',
  tickets: 'tickets',
  ticket: 'tickets',
  support: 'tickets',
  transcript: 'tickets',
  transcripts: 'tickets',
  setup: 'setup',
  settings: 'setup',
  config: 'setup',
  welcome: 'setup',
  invite: 'setup',
  permissions: 'setup',
  perms: 'setup',
  prefix: 'setup',
  aichat: 'aichat',
  explain: 'aichat',
  ai: 'aichat',
  ask: 'aichat',
  chat: 'aichat',
};

/** Every word `parseTopic` maps to a page, `home` included (for tests that check their own list). */
export const topicAliases: readonly string[] = Object.keys(aliases);

/** Whether one word names a help page (or an alias of one), as `parseTopic` would read it. */
export function isTopicWord(input: string): boolean {
  const key = input
    .trim()
    .toLowerCase()
    .replace(/^[/?!.]+/, '');
  return key === 'home' || Object.hasOwn(aliases, key);
}

/** A forgiving topic lookup for `?help <topic>`; anything unknown opens the home page. */
export function parseTopic(input: string | undefined): HelpPage {
  const key = (input ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[/?!.]+/, '');
  return Object.hasOwn(aliases, key) ? (aliases[key] as HelpPage) : 'home';
}
