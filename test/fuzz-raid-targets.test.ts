import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { raidLimits } from '../src/features/raid/config.js';
import { parseRaidTargets } from '../src/features/raid/targets.js';

const maxSnowflake = 18_446_744_073_709_551_615n;
const id = fc.bigInt({ min: 10_000_000_000_000_000n, max: maxSnowflake }).map(String);
const form = fc.constantFrom(
  (user: string) => user,
  (user: string) => `<@${user}>`,
  (user: string) => `<@!${user}>`,
);
const separator = fc.constantFrom(' ', ',', ', ', '\n', '\r\n', '\t', ' ,\n ', '\u00a0');
/** Entries that look like a user but are not one, and plain words. */
const junk = fc.oneof(
  fc.constantFrom(
    '<@&300000000000000000>',
    '<#300000000000000000>',
    '<@300000000000000000',
    '@everyone',
    '1234',
    '030000000000000000000',
    '18446744073709551616',
    '３00000000000000000',
    '3e17',
    '-300000000000000000',
    '300000000000000000;300000000000000001',
  ),
  fc.stringMatching(/^[a-z*_`<>[\]()]{1,12}$/u).filter((text) => !text.includes('><')),
);

describe('raid target list fuzz', () => {
  it('finds every user once, in order, and reports everything else', async () => {
    const entry = fc.oneof(
      { weight: 3, arbitrary: fc.record({ user: id, form }) },
      junk.map((text) => ({ text })),
    );
    await fc.assert(
      fc.property(fc.array(fc.tuple(entry, separator), { maxLength: 40 }), (entries) => {
        const text = entries
          .map(([item, gap]) => ('user' in item ? item.form(item.user) : item.text) + gap)
          .join('');
        const users = entries.flatMap(([item]) => ('user' in item ? [item.user] : []));
        const words = entries.flatMap(([item]) => ('text' in item ? [item.text] : []));
        const parsed = parseRaidTargets(text);
        expect(parsed.ids).toEqual([...new Set(users)]);
        expect(parsed.duplicates).toBe(users.length - parsed.ids.length);
        expect(parsed.invalid).toEqual([...new Set(words)]);
      }),
    );
  });

  it('never throws, and only ever returns user IDs', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 300 }), (text) => {
        for (const user of parseRaidTargets(text).ids) {
          expect(user).toMatch(/^[1-9]\d{16,19}$/u);
          expect(BigInt(user) <= maxSnowflake).toBe(true);
        }
      }),
    );
  });

  it('splits mentions pasted side by side', () => {
    expect(parseRaidTargets('<@300000000000000001><@!300000000000000002>')).toEqual({
      ids: ['300000000000000001', '300000000000000002'],
      duplicates: 0,
      invalid: [],
    });
  });

  it('keeps every user of a list over the limit, so it can be refused and not cut', () => {
    const users = Array.from({ length: raidLimits.maxTargets + 1 }, (_, i) =>
      String(300_000_000_000_000_000n + BigInt(i)),
    );
    expect(parseRaidTargets(users.join('\n')).ids).toEqual(users);
    // The longest list that is allowed fits in the option, even as mentions.
    const longest = users.slice(1).map(() => `<@!${maxSnowflake}>`);
    expect(longest.join(' ').length).toBeLessThanOrEqual(raidLimits.inputLength);
  });
});
