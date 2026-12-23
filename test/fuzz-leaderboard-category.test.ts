import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isLeaderboardCategory,
  leaderboardCategories,
  parseLeaderboardCategory,
} from '../src/features/stats/index.js';

describe('parseLeaderboardCategory', () => {
  it('reads every category name, in any case and padding', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...leaderboardCategories),
        fc.boolean(),
        fc.stringMatching(/^ {0,3}$/),
        (category, upper, pad) => {
          const word = `${pad}${upper ? category.toUpperCase() : category}${pad}`;
          expect(parseLeaderboardCategory(word)).toBe(category);
        },
      ),
    );
  });

  it('returns a real category or nothing for any input', async () => {
    await fc.assert(
      fc.property(fc.string(), (word) => {
        const parsed = parseLeaderboardCategory(word);
        if (parsed !== undefined) expect(isLeaderboardCategory(parsed)).toBe(true);
      }),
    );
  });

  it('ignores object prototype names', () => {
    for (const word of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(parseLeaderboardCategory(word)).toBeUndefined();
    }
  });

  it('reads the short names', () => {
    expect(parseLeaderboardCategory('jp')).toBe('jackpots');
    expect(parseLeaderboardCategory('cf')).toBe('coinflip');
    expect(parseLeaderboardCategory('win')).toBe('biggest-win');
    expect(parseLeaderboardCategory('money')).toBe('coins');
  });
});
