import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fuzzSeed, pinnedSeed } from './support/fast-check.js';

// Read before anything here could reconfigure it: this is what the setup file left behind.
const configured = fc.readConfigureGlobal().seed;

describe('fast-check seed setup', () => {
  it('reaches the fast-check instance the test files use', () => {
    expect(configured).toBe(fuzzSeed(process.env.FUZZ_SEED));
  });

  it('pins by default and leaves seeds random on request', () => {
    expect(fuzzSeed(undefined)).toBe(pinnedSeed);
    expect(fuzzSeed('')).toBe(pinnedSeed);
    expect(fuzzSeed('random')).toBeUndefined();
  });

  it('takes any 32-bit integer as the seed', async () => {
    await fc.assert(
      fc.property(fc.integer(), (seed) => {
        expect(fuzzSeed(String(seed))).toBe(seed | 0);
      }),
    );
  });

  it('rejects everything else', async () => {
    const bad = fc.oneof(
      fc.string().filter((value) => value !== '' && value !== 'random' && !/^-?\d+$/.test(value)),
      fc.integer({ min: 2 ** 31, max: Number.MAX_SAFE_INTEGER }).map(String),
      fc.integer({ min: Number.MIN_SAFE_INTEGER, max: -(2 ** 31) - 1 }).map(String),
      fc.constantFrom(' 1', '1 ', '1.5', '1e3', '0x10', '+1', 'Random', 'NaN'),
    );
    await fc.assert(
      fc.property(bad, (value) => {
        expect(() => fuzzSeed(value)).toThrow(/FUZZ_SEED must be/);
      }),
    );
  });
});
