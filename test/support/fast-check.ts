// Vitest setup file: every property test without its own seed uses the same one, so a run on an
// unchanged tree gives an unchanged result. FUZZ_SEED=<integer> picks another seed and
// FUZZ_SEED=random lets fast-check choose (the nightly workflow). A failure prints its seed.
import * as fc from 'fast-check';

export const pinnedSeed = 20_261_223;

/** The seed to pin for a FUZZ_SEED value; undefined leaves fast-check's random seeds. */
export function fuzzSeed(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return pinnedSeed;
  if (value === 'random') return undefined;
  const seed = Number(value);
  // fast-check seeds are 32-bit: a wider number would silently be mixed into another seed.
  if (!/^-?\d+$/.test(value) || seed !== (seed | 0)) {
    throw new Error(
      `FUZZ_SEED must be "random" or an integer from -2147483648 to 2147483647, got "${value}"`,
    );
  }
  return seed;
}

const seed = fuzzSeed(process.env.FUZZ_SEED);
if (seed !== undefined) fc.configureGlobal({ ...fc.readConfigureGlobal(), seed });
