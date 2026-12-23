import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  aiChat,
  costPico,
  picoToUsd,
  usdToPico,
  worstCaseCostPico,
} from '../src/features/ai-chat/index.js';

describe('ai chat cost', () => {
  it('prices a million tokens of each kind exactly', () => {
    expect(
      picoToUsd(costPico({ promptTokens: 1_000_000, completionTokens: 0, cachedTokens: 0 })),
    ).toBe(0.05);
    expect(
      picoToUsd(costPico({ promptTokens: 0, completionTokens: 1_000_000, cachedTokens: 0 })),
    ).toBe(0.16);
    expect(
      picoToUsd(
        costPico({ promptTokens: 1_000_000, completionTokens: 0, cachedTokens: 1_000_000 }),
      ),
    ).toBe(0.0075);
  });

  it('bills cached tokens at the cached price and the rest at the input price', () => {
    const cost = costPico({ promptTokens: 100, completionTokens: 10, cachedTokens: 40 });
    expect(cost).toBe(60 * 50_000 + 40 * 7_500 + 10 * 160_000);
  });

  it('clamps nonsense cached counts', () => {
    expect(costPico({ promptTokens: 10, completionTokens: 0, cachedTokens: 99 })).toBe(10 * 7_500);
    expect(costPico({ promptTokens: 10, completionTokens: 0, cachedTokens: -5 })).toBe(10 * 50_000);
  });

  it('converts the budget to whole pico-USD', () => {
    expect(usdToPico(1)).toBe(1e12);
    expect(usdToPico(0.1 + 0.2)).toBe(3e11);
    expect(Number.isSafeInteger(usdToPico(1000))).toBe(true);
  });

  it('reserves more than any real call of that size can cost', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: aiChat.maxTokens }),
        fc.nat(),
        (bytes, completion, cachedSeed) => {
          const prompt = bytes + aiChat.templateOverheadTokens;
          const actual = costPico({
            promptTokens: prompt,
            completionTokens: completion,
            cachedTokens: cachedSeed % (prompt + 1),
          });
          expect(actual).toBeLessThanOrEqual(worstCaseCostPico(bytes));
        },
      ),
    );
  });

  it('keeps a default call far below the default daily budget', () => {
    // Hundreds of worst-case calls fit in a day; a call is settled to its real usage after.
    expect(worstCaseCostPico(2_500)).toBeLessThan(usdToPico(aiChat.dailyBudgetUsd) / 500);
  });
});
