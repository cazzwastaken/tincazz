import * as fc from 'fast-check';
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
  it('is symmetric, stable and within 0-100', async () => {
    await fc.assert(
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
  it('a blended name is never empty, short, and free of control and bidi characters', async () => {
    await fc.assert(
      fc.property(messyText, messyText, (a, b) => {
        const name = blendNames(a, b);
        expect(name.length).toBeGreaterThan(0);
        expect(graphemes(name).length).toBeLessThanOrEqual(nameGraphemes);
        expect(name).not.toMatch(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u);
        expect(name).toBe(name.trim() || name);
      }),
    );
  });

  it('only uses whole graphemes of the two cleaned names', async () => {
    await fc.assert(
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

  it('starts with the first name and ends with the second for plain names', async () => {
    const word = fc.stringMatching(/^[a-z]{1,12}$/);
    await fc.assert(
      fc.property(word, word, (a, b) => {
        const name = blendNames(a, b);
        expect(name.startsWith(a.slice(0, Math.ceil(a.length / 2)))).toBe(true);
        expect(b.endsWith(name.slice(-1))).toBe(true);
      }),
    );
  });

  // Names stitched from link, mention and markdown pieces, so the property meets them often.
  const linkyText = fc
    .array(
      fc.oneof(
        fc.constantFrom(
          '[',
          '](',
          ')',
          '://',
          'https',
          'discord.gg/',
          'discord.com/invite/',
          '<',
          '>',
          '@',
          'id:',
          'customize',
          '#',
          '*',
          '_',
          '\\',
          '~',
          '|',
          '`',
          ']',
          'https://_x_',
          'https://__x__',
          '.gg/',
          '.com/',
          ' ',
          '\u200b',
          '.',
          '/',
        ),
        fc.string({ maxLength: 4 }),
      ),
      { maxLength: 16 },
    )
    .map((parts) => parts.join(''));

  /**
   * Whether every markdown character in `text` is escaped, read the way Discord does: a backslash
   * escapes the one character after it (a backslash included), any other markdown character is live.
   */
  function allEscaped(text: string): boolean {
    const markdown = new Set(['\\', '*', '_', '~', '|', '`', '[', ']', '<']);
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i++) {
      if (chars[i] === '\\') {
        if (!markdown.has(chars[i + 1] ?? '')) return false; // a stray backslash
        i++;
      } else if (markdown.has(chars[i] ?? '')) {
        return false;
      }
    }
    return true;
  }

  it('markdown names never carry a link, mention or unescaped markdown', async () => {
    await fc.assert(
      fc.property(fc.oneof(messyText, linkyText), (raw) => {
        // The social default, and a DM's server name (`serverName`: longer, another fallback).
        for (const options of [undefined, { maxGraphemes: 100, fallback: 'the server' }]) {
          const name = markdownName(raw, options);
          expect(name).not.toContain('](');
          expect(name).not.toContain('://');
          for (const tld of ['.gg/', '.com/', '.co/']) expect(name).not.toContain(tld);
          expect(allEscaped(name)).toBe(true);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('a name with nothing visible becomes someone', async () => {
    const invisible = fc.constantFrom(
      ' ',
      '\u3164',
      '\u2800',
      '\u115f',
      '\u1160',
      '\uffa0',
      '\u200d',
      '\u200c',
      '\u200b',
      '\u202e',
      '\ufe0f',
      '\u0301',
      '\u180e',
      '\t',
      '\u2065',
      '\ufff0',
      '\u{e0080}',
      '\u{1d159}',
    );
    await fc.assert(
      fc.property(fc.array(invisible, { maxLength: 12 }), (parts) => {
        expect(cleanDisplayName(parts.join(''))).toBe('someone');
      }),
    );
  });
});

describe('parseUserArgs properties', () => {
  const mention = snowflake.chain((id) =>
    fc.constantFrom(`<@${id}>`, `<@!${id}>`, id).map((token) => ({ id, token })),
  );

  it('reads up to max mentions or IDs in order', async () => {
    await fc.assert(
      fc.property(fc.array(mention, { maxLength: 2 }), (users) => {
        const parsed = parseUserArgs(users.map((u) => u.token).join('  '), 2);
        expect(parsed).toEqual({ userIds: users.map((u) => u.id) });
      }),
    );
  });

  it('refuses too many users or any other word', async () => {
    await fc.assert(
      fc.property(fc.array(mention, { minLength: 3, maxLength: 5 }), (users) => {
        expect(parseUserArgs(users.map((u) => u.token).join(' '), 2)).toEqual({ error: 'usage' });
      }),
    );
    await fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,10}$/), mention, (word, user) => {
        expect(parseUserArgs(`${user.token} ${word}`, 2)).toEqual({ error: 'usage' });
      }),
    );
  });

  it('never throws on any input', async () => {
    await fc.assert(
      fc.property(messyText, fc.integer({ min: 0, max: 3 }), (rest, max) => {
        const parsed = parseUserArgs(rest, max);
        if ('userIds' in parsed) expect(parsed.userIds.length).toBeLessThanOrEqual(max);
      }),
    );
  });
});

describe('blendNames with Thai and Lao (fuzz)', () => {
  // Thai and Lao write some vowels before the consonant they follow in speech, as their own
  // grapheme: a cut between the two strands the vowel. Thai names on one side and Lao on the
  // other make the seam unambiguous in the result.
  const leading = /^[เ-ไເ-ໄ]$/u;
  const thai = fc.array(fc.constantFrom('เ', 'แ', 'โ', 'ใ', 'ไ', 'บ', 'ส', 'ซั', 'ง', 'ก่'), {
    minLength: 1,
    maxLength: 8,
  });
  const lao = fc.array(fc.constantFrom('ເ', 'ແ', 'ໂ', 'ໃ', 'ໄ', 'ກ', 'ປ', 'ນ້', 'ວ'), {
    minLength: 1,
    maxLength: 8,
  });

  it('never cuts a leading vowel from its consonant', async () => {
    await fc.assert(
      fc.property(thai, lao, (a, b) => {
        const first = graphemes(a.join(''));
        const second = graphemes(b.join(''));
        const result = graphemes(blendNames(a.join(''), b.join('')));
        const isThai = (g: string) => /[฀-๿]/u.test(g);
        const head = result.filter(isThai);
        const tail = result.filter((g) => !isThai(g));
        expect(result).toEqual([...head, ...tail]);
        expect(first.slice(0, head.length)).toEqual(head);
        expect(head.length).toBeGreaterThan(0);
        expect(tail.length).toBeGreaterThan(0);
        // the head ends on a whole syllable start, unless it is the whole name
        if (head.length < first.length) expect(leading.test(head.at(-1) ?? '')).toBe(false);
        // the tail is the end of the second name, and does not start after a leading vowel
        const start = second.length - tail.length;
        expect(second.slice(start)).toEqual(tail);
        if (start > 0) expect(leading.test(second[start - 1] ?? '')).toBe(false);
      }),
    );
  });
});

describe('blendNames with joining scripts (fuzz)', () => {
  // a virama or coeng joins its consonant to the next one; a vowel sign belongs to the one before
  const joins = /[्্੍્୍்్್്්្္‍]$/u;
  const kannada = fc.array(fc.constantFrom('ಕ', 'ನ್', 'ನ', 'ಡ', 'ಮಾ'), {
    minLength: 1,
    maxLength: 8,
  });
  // a name starts with a letter: a leading mark would join the other name's last letter
  const myanmar = fc
    .array(fc.constantFrom('မ', 'ာ', 'န်', 'ြ', 'ခ'), { minLength: 1, maxLength: 8 })
    .filter((parts) => !/^\p{M}/u.test(parts[0] ?? ''));

  it('never cuts after a joining mark or before a mark', async () => {
    await fc.assert(
      fc.property(kannada, myanmar, (a, b) => {
        const first = graphemes(a.join(''));
        const second = graphemes(b.join(''));
        const result = graphemes(blendNames(a.join(''), b.join('')));
        const isKannada = (g: string) => /[ಀ-೿]/u.test(g);
        const head = result.filter(isKannada);
        const tail = result.filter((g) => !isKannada(g));
        expect(result).toEqual([...head, ...tail]);
        expect(first.slice(0, head.length)).toEqual(head);
        if (head.length < first.length) {
          expect(joins.test(head.at(-1) ?? '')).toBe(false);
          expect(/^\p{M}/u.test(first[head.length] ?? '')).toBe(false);
        }
        const start = second.length - tail.length;
        expect(second.slice(start)).toEqual(tail);
        if (start > 0) {
          expect(joins.test(second[start - 1] ?? '')).toBe(false);
          expect(/^\p{M}/u.test(tail[0] ?? '')).toBe(false);
        }
      }),
    );
  });
});
