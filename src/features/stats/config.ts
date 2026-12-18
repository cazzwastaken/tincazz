export const leaderboardCategories = [
  'coins',
  'biggest-win',
  'jackpots',
  'profit',
  'spins',
  'coinflip',
  'dice',
] as const;

export type LeaderboardCategory = (typeof leaderboardCategories)[number];

export const categoryLabels: Record<LeaderboardCategory, string> = {
  coins: 'Coins',
  'biggest-win': 'Biggest spin win',
  jackpots: 'Jackpots',
  profit: 'Gamba profit',
  spins: 'Spins',
  coinflip: 'Coinflip net (vs bot)',
  dice: 'Dice net',
};

export const leaderboardPageSize = 10;

export function isLeaderboardCategory(value: string): value is LeaderboardCategory {
  return (leaderboardCategories as readonly string[]).includes(value);
}

/** Words a prefix command accepts for each board, besides the category names themselves. */
const categoryWords: Record<string, LeaderboardCategory> = {
  coin: 'coins',
  money: 'coins',
  rich: 'coins',
  bal: 'coins',
  balance: 'coins',
  biggest: 'biggest-win',
  bigwin: 'biggest-win',
  win: 'biggest-win',
  wins: 'biggest-win',
  jackpot: 'jackpots',
  jp: 'jackpots',
  net: 'profit',
  spin: 'spins',
  gamba: 'spins',
  cf: 'coinflip',
  flip: 'coinflip',
  flips: 'coinflip',
};

/** Reads a board name typed after `?leaderboard` (`?top dice`, `?lb jp`), case ignored. */
export function parseLeaderboardCategory(word: string): LeaderboardCategory | undefined {
  const key = word.trim().toLowerCase();
  if (isLeaderboardCategory(key)) return key;
  return Object.hasOwn(categoryWords, key) ? categoryWords[key] : undefined;
}
