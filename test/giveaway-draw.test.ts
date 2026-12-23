import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  drawVerified,
  drawWeighted,
  type PoolEntry,
  poolFingerprint,
} from '../src/features/giveaways/draw.js';

/** A deterministic `pick` from a seed (mulberry32). */
function seededPick(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

const poolArb = fc.uniqueArray(
  fc.record({ userId: fc.stringMatching(/^\d{17,19}$/), weight: fc.integer({ min: 1, max: 26 }) }),
  { selector: (entry) => entry.userId, maxLength: 60 },
);

describe('drawWeighted', () => {
  it('never draws a user twice nor more than the pool or the count', async () => {
    await fc.assert(
      fc.property(poolArb, fc.integer({ min: 0, max: 80 }), fc.integer(), (pool, count, seed) => {
        const winners = drawWeighted(pool, count, seededPick(seed));
        expect(new Set(winners).size).toBe(winners.length);
        expect(winners.length).toBe(Math.min(count, pool.length));
        const ids = new Set(pool.map((entry) => entry.userId));
        for (const winner of winners) expect(ids.has(winner)).toBe(true);
      }),
    );
  });

  it('gives each user exactly as many first picks as they have entries', async () => {
    await fc.assert(
      fc.property(
        poolArb.filter((pool) => pool.length > 0),
        (pool) => {
          const total = pool.reduce((sum, entry) => sum + entry.weight, 0);
          const counts = new Map<string, number>();
          for (let r = 0; r < total; r++) {
            const [winner] = drawWeighted(pool, 1, () => r);
            counts.set(winner as string, (counts.get(winner as string) ?? 0) + 1);
          }
          for (const entry of pool) expect(counts.get(entry.userId)).toBe(entry.weight);
        },
      ),
    );
  });

  it('draws users in proportion to their entries in a seeded simulation', () => {
    const pool: PoolEntry[] = [
      { userId: 'a', weight: 1 },
      { userId: 'b', weight: 2 },
      { userId: 'c', weight: 5 },
      { userId: 'd', weight: 26 },
      { userId: 'e', weight: 1 },
    ];
    const total = 35;
    const trials = 100_000;
    const pick = seededPick(42);
    const counts = new Map<string, number>();
    for (let i = 0; i < trials; i++) {
      const [winner] = drawWeighted(pool, 1, pick);
      counts.set(winner as string, (counts.get(winner as string) ?? 0) + 1);
    }
    for (const { userId, weight } of pool) {
      const expected = (trials * weight) / total;
      // Within 5 standard deviations of a binomial count.
      const sd = Math.sqrt(expected * (1 - weight / total));
      expect(Math.abs((counts.get(userId) ?? 0) - expected)).toBeLessThan(5 * sd);
    }
  });

  it('draws the rest in proportion once a winner is taken out', () => {
    const pool: PoolEntry[] = [
      { userId: 'a', weight: 10 },
      { userId: 'b', weight: 1 },
      { userId: 'c', weight: 3 },
    ];
    // Exhaustive over the second pick after `a` (the first 10 values) is drawn: b 1 of 4, c 3 of 4.
    const seconds = [0, 1, 2, 3].map((r) => {
      const picks = [0, r];
      return drawWeighted(pool, 2, () => picks.shift() as number)[1];
    });
    expect(seconds).toEqual(['b', 'c', 'c', 'c']);
  });

  it('handles empty pools, zero counts and duplicate or weightless entries', () => {
    const pick = seededPick(1);
    expect(drawWeighted([], 3, pick)).toEqual([]);
    expect(drawWeighted([{ userId: 'a', weight: 1 }], 0, pick)).toEqual([]);
    const pool = [
      { userId: 'a', weight: 3 },
      { userId: 'a', weight: 5 },
      { userId: 'b', weight: 0 },
    ];
    expect(drawWeighted(pool, 5, pick)).toEqual(['a']);
  });

  it('draws from a full pool quickly', () => {
    const pool = Array.from({ length: 50_000 }, (_, i) => ({
      userId: String(1_000_000_000_000_000 + i),
      weight: 1 + (i % 26),
    }));
    const started = performance.now();
    const all = drawWeighted(pool, pool.length, seededPick(7));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(new Set(all).size).toBe(pool.length);
  });

  it('is deterministic for a given pick', async () => {
    await fc.assert(
      fc.property(poolArb, fc.integer(), (pool, seed) => {
        expect(drawWeighted(pool, 5, seededPick(seed))).toEqual(
          drawWeighted(pool, 5, seededPick(seed)),
        );
      }),
    );
  });
});

describe('drawVerified', () => {
  it('draws the same eligible people after narrowing the pool', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.string({ minLength: 1 }), { maxLength: 30 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer(),
        async (users, count, after, seed) => {
          const pool = users.map((userId) => ({ userId, weight: userId.length }));
          const eligible = new Set(users.filter((_, i) => i % 3 === 0));
          const winners = await drawVerified(
            pool,
            count,
            seededPick(seed),
            async (userId) => eligible.has(userId),
            { after, narrow: async (rest) => rest.filter((e) => eligible.has(e.userId)) },
          );
          expect(winners).toHaveLength(Math.min(count, eligible.size));
          expect(new Set(winners).size).toBe(winners.length);
          expect(winners.every((userId) => eligible.has(userId))).toBe(true);
        },
      ),
    );
  });

  it('drops picks that fail verification and keeps drawing', async () => {
    await fc.assert(
      fc.property(
        poolArb,
        fc.integer({ min: 0, max: 30 }),
        fc.integer(),
        fc.func(fc.boolean()),
        async (pool, count, seed, passes) => {
          const verify = vi.fn(async (userId: string) => passes(userId));
          const winners = await drawVerified(pool, count, seededPick(seed), verify);
          const eligible = pool.filter((entry) => passes(entry.userId)).length;
          expect(winners.length).toBe(Math.min(count, eligible));
          expect(new Set(winners).size).toBe(winners.length);
          for (const winner of winners) expect(passes(winner)).toBe(true);
          const checked = verify.mock.calls.map(([userId]) => userId);
          expect(new Set(checked).size).toBe(checked.length);
          // Stops verifying as soon as the count is reached.
          if (winners.length === count && count > 0) expect(checked.at(-1)).toBe(winners.at(-1));
        },
      ),
    );
  });

  it('matches drawWeighted when everyone passes', async () => {
    const pool = [
      { userId: 'a', weight: 2 },
      { userId: 'b', weight: 7 },
      { userId: 'c', weight: 1 },
    ];
    expect(await drawVerified(pool, 2, seededPick(3), async () => true)).toEqual(
      drawWeighted(pool, 2, seededPick(3)),
    );
  });

  it('lets a verification error through', async () => {
    const pool = [{ userId: 'a', weight: 1 }];
    await expect(
      drawVerified(
        pool,
        1,
        () => 0,
        async () => Promise.reject(new Error('rate limited')),
      ),
    ).rejects.toThrow('rate limited');
  });
});

describe('poolFingerprint', () => {
  it('is 12 hex digits, independent of order, and changes with any weight', async () => {
    await fc.assert(
      fc.property(
        poolArb.filter((pool) => pool.length > 0),
        fc.integer(),
        (pool, seed) => {
          const fingerprint = poolFingerprint(pool);
          expect(fingerprint).toMatch(/^[0-9a-f]{12}$/);
          const shuffled = drawWeighted(pool, pool.length, seededPick(seed)).map(
            (id) => pool.find((entry) => entry.userId === id) as PoolEntry,
          );
          expect(poolFingerprint(shuffled)).toBe(fingerprint);
          const [first, ...rest] = pool as [PoolEntry, ...PoolEntry[]];
          expect(poolFingerprint([{ ...first, weight: first.weight + 1 }, ...rest])).not.toBe(
            fingerprint,
          );
        },
      ),
    );
  });

  it('hashes the sorted id:weight lines', () => {
    expect(poolFingerprint([])).toBe('e3b0c44298fc');
  });
});
