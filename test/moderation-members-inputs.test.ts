import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseModerationUserId } from '../src/features/moderation/member-inputs.js';

const minimum = 10n ** 16n;
const maximum = (1n << 64n) - 1n;
const id = fc.bigInt({ min: minimum, max: maximum }).map(String);

describe('moderation user IDs', () => {
  it('preserves Discord snowflakes exactly, including their boundary values', async () => {
    expect(parseModerationUserId(minimum.toString())).toBe(minimum.toString());
    expect(parseModerationUserId(maximum.toString())).toBe(maximum.toString());
    await fc.assert(
      fc.property(id, (input) => parseModerationUserId(input) === input),
      { seed: 39 },
    );
  });

  it('rejects out-of-range snowflakes without rounding', async () => {
    const outside = fc.oneof(
      fc.bigInt({ min: 0n, max: minimum - 1n }),
      fc.bigInt({ min: maximum + 1n, max: maximum * 2n }),
    );
    expect(parseModerationUserId((maximum + 1n).toString())).toBeUndefined();
    await fc.assert(
      fc.property(outside, (input) => parseModerationUserId(input.toString()) === undefined),
      { seed: 40 },
    );
  });

  it('rejects mentions, non-canonical numbers, and whitespace', async () => {
    const edit = fc.constantFrom(
      (input: string) => `<@${input}>`,
      (input: string) => `0${input}`,
      (input: string) => `+${input}`,
      (input: string) => `${input}\n`,
      (input: string) => ` ${input}`,
    );
    await fc.assert(
      fc.property(id, edit, (input, change) => !parseModerationUserId(change(input))),
      {
        seed: 41,
      },
    );
  });
});
