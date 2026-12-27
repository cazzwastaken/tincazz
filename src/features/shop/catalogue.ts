import type { CosmeticKind } from '../../db/schema.js';

/**
 * Something a member wears on `/balance` and `/stats`. The catalogue is fixed: nobody writes
 * their own. IDs are stored, so never rename or reuse one; one taken out of here is no longer
 * sold or shown, and comes back with everyone who bought it when it is listed again.
 */
export interface Cosmetic {
  /** `<kind>-<name>`: at most 24 lower case letters, digits and dashes (custom IDs carry it). */
  id: `${CosmeticKind}-${string}`;
  kind: CosmeticKind;
  name: string;
  price: number;
  /** The accent's colour. */
  color?: number;
  /** The badge's emoji: a standard one, so it shows in every server. */
  emoji?: string;
}

const accent = (id: string, name: string, price: number, color: number): Cosmetic => ({
  id: `accent-${id}`,
  kind: 'accent',
  name,
  price,
  color,
});
const title = (id: string, name: string, price: number): Cosmetic => ({
  id: `title-${id}`,
  kind: 'title',
  name,
  price,
});
const badge = (id: string, emoji: string, name: string, price: number): Cosmetic => ({
  id: `badge-${id}`,
  kind: 'badge',
  name,
  price,
  emoji,
});

/**
 * At most 25 of a kind (one select menu). No title or badge may look like staff or an official
 * role: no moderator, owner or verified words, and no crown, shield, hammer or check mark
 * (`test/shop-cosmetics.test.ts`). Accents stay away from the red of an error card.
 */
export const cosmetics: readonly Cosmetic[] = [
  accent('rose', 'Rose', 2_000, 0xff8fab),
  accent('mint', 'Mint', 2_000, 0x7bdcb5),
  accent('sky', 'Sky', 2_000, 0x74c0fc),
  accent('lavender', 'Lavender', 4_000, 0xb197fc),
  accent('tangerine', 'Tangerine', 4_000, 0xff922b),
  accent('teal', 'Teal', 6_000, 0x12b886),
  accent('magenta', 'Magenta', 10_000, 0xd6336c),
  accent('midnight', 'Midnight', 15_000, 0x1b1f3b),
  accent('pearl', 'Pearl', 25_000, 0xf8f9fa),
  accent('aurora', 'Aurora', 120_000, 0x38f9d7),
  title('early-bird', 'Early Bird', 3_000),
  title('night-owl', 'Night Owl', 3_000),
  title('lucky-duck', 'Lucky Duck', 5_000),
  title('coin-collector', 'Coin Collector', 5_000),
  title('dice-goblin', 'Dice Goblin', 8_000),
  title('snake-charmer', 'Snake Charmer', 10_000),
  title('pot-stirrer', 'Pot Stirrer', 15_000),
  title('high-roller', 'High Roller', 25_000),
  title('golden-goose', 'Golden Goose', 150_000),
  title('living-legend', 'Living Legend', 500_000),
  badge('clover', '🍀', 'Clover', 2_500),
  badge('coin', '🪙', 'Coin', 2_500),
  badge('dice', '🎲', 'Dice', 5_000),
  badge('frog', '🐸', 'Frog', 5_000),
  badge('moon', '🌙', 'Moon', 7_500),
  badge('bolt', '⚡', 'Bolt', 10_000),
  badge('invader', '👾', 'Invader', 15_000),
  badge('flame', '🔥', 'Flame', 25_000),
  badge('dragon', '🐉', 'Dragon', 200_000),
  badge('diamond', '💎', 'Diamond', 1_000_000),
];

const byId = new Map<string, Cosmetic>(cosmetics.map((item) => [item.id, item]));

export const findCosmetic = (id: string): Cosmetic | undefined => byId.get(id);

/** How an item is written: a badge leads with its emoji. */
export const cosmeticLabel = ({ emoji, name }: Cosmetic): string =>
  emoji ? `${emoji} ${name}` : name;
