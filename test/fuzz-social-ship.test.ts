import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  blendNames,
  cleanDisplayName,
  graphemes,
  markdownName,
  nameGraphemes,
  parseUserArgs,
  shipPercent,
  shipVerdict,
} from '../src/features/social/index.js';

const snowflake = fc.bigInt({ min: 10n ** 16n, max: 2n ** 63n - 1n }).map(String);
const anyText = fc.string({ unit: 'grapheme', maxLength: 60 });
const messyText = fc.oneof(
  anyText,
  fc.string({ unit: 'binary', maxLength: 60 }),
  fc.string({ maxLength: 60 }),
);

describe('ship properties', () => {
  it('is symmetric, stable and within 0-100', () => {
    fc.assert(
      fc.property(snowflake, snowflake, (a, b) => {
        const p = shipPercent(a, b);
        expect(Number.isInteger(p)).toBe(true);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(100);
        expect(shipPercent(b, a)).toBe(p);
        expect(shipPercent(a, b)).toBe(p);
        expect(shipVerdict(b, a)).toBe(shipVerdict(a, b));
      }),
    );
  });
});

describe('name properties', () => {
  it('a blended name is never empty, short, and free of control and bidi characters', () => {
    fc.assert(
      fc.property(messyText, messyText, (a, b) => {
        const name = blendNames(a, b);
        expect(name.length).toBeGreaterThan(0);
        expect(graphemes(name).length).toBeLessThanOrEqual(nameGraphemes);
        expect(name).not.toMatch(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u);
        expect(name).toBe(name.trim() || name);
      }),
    );
  });

  it('only uses whole graphemes of the two cleaned names', () => {
    fc.assert(
      fc.property(anyText, anyText, (a, b) => {
        const name = graphemes(blendNames(a, b));
        const pool = new Set([
          ...graphemes(cleanDisplayName(a)),
          ...graphemes(cleanDisplayName(b)),
        ]);
        for (const part of name) expect(pool.has(part)).toBe(true);
      }),
    );
  });

  it('starts with the first name and ends with the second for plain names', () => {
    const word = fc.stringMatching(/^[a-z]{1,12}$/);
    fc.assert(
      fc.property(word, word, (a, b) => {
        const name = blendNames(a, b);
        expect(name.startsWith(a.slice(0, Math.ceil(a.length / 2)))).toBe(true);
        expect(b.endsWith(name.slice(-1))).toBe(true);
      }),
    );
  });

  it('markdown names never carry mention syntax or unescaped markdown', () => {
    fc.assert(
      fc.property(messyText, (raw) => {
        const name = markdownName(raw);
        expect(name).not.toMatch(/<[@#:/]|<a:|<t:/);
        expect(name).not.toMatch(/(^|[^\\])\*\*/);
      }),
    );
  });
});

describe('parseUserArgs properties', () => {
  const mention = snowflake.chain((id) =>
    fc.constantFrom(`<@${id}>`, `<@!${id}>`, id).map((token) => ({ id, token })),
  );

  it('reads up to max mentions or IDs in order', () => {
    fc.assert(
      fc.property(fc.array(mention, { maxLength: 2 }), (users) => {
        const parsed = parseUserArgs(users.map((u) => u.token).join('  '), 2);
        expect(parsed).toEqual({ userIds: users.map((u) => u.id) });
      }),
    );
  });

  it('refuses too many users or any other word', () => {
    fc.assert(
      fc.property(fc.array(mention, { minLength: 3, maxLength: 5 }), (users) => {
        expect(parseUserArgs(users.map((u) => u.token).join(' '), 2)).toEqual({ error: 'usage' });
      }),
    );
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,10}$/), mention, (word, user) => {
        expect(parseUserArgs(`${user.token} ${word}`, 2)).toEqual({ error: 'usage' });
      }),
    );
  });

  it('never throws on any input', () => {
    fc.assert(
      fc.property(messyText, fc.integer({ min: 0, max: 3 }), (rest, max) => {
        const parsed = parseUserArgs(rest, max);
        if ('userIds' in parsed) expect(parsed.userIds.length).toBeLessThanOrEqual(max);
      }),
    );
  });
});
