import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  commandRemainder,
  isQuoteThemeName,
  limits,
  parseAvatarArgs,
  parseBubbleArgs,
  parseGifArgs,
  parseImageTextArgs,
  parseMessageLink,
  parseQuoteArgs,
  quoteThemeNames,
} from '../src/features/imaging/index.js';

/** Inputs made of real quote tokens and some noise, so valid combinations come up often. */
const quoteTokens = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        ...quoteThemeNames,
        'theme:mint',
        'THEME=neon',
        'chain',
        'chain:3',
        'chain:9',
      ),
      fc.constantFrom('400000000000000000', '300000000000000000-400000000000000000', 'chain:1'),
      fc.stringMatching(/^\S{1,8}$/),
    ),
    { maxLength: 4 },
  )
  .map((tokens) => tokens.join(' '));

describe('args fuzz', () => {
  it('never throws on any string', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), fc.string(), (x, p) => {
        parseBubbleArgs(x);
        parseAvatarArgs(x);
        parseImageTextArgs(x);
        parseGifArgs(x);
        parseQuoteArgs(x);
        commandRemainder(x, p, 'caption');
      }),
    );
  });

  it('avatar accepts one user ID or mention and nothing more', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[0-9]{17,20}$/),
        fc.constantFrom('', '<@', '<@!'),
        (userId, open) => {
          const token = open ? `${open}${userId}>` : userId;
          expect(parseAvatarArgs(` ${token}\n`)).toEqual({ userId });
          expect(parseAvatarArgs(`${token} ${token}`)).toEqual({ error: 'usage' });
        },
      ),
    );
  });

  it('gif accepts a single URL with optional angle brackets and surrounding whitespace', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9_-]{1,40}$/),
        fc.boolean(),
        fc.constantFrom('', ' ', '\t', '\r\n'),
        (path, wrapped, padding) => {
          const url = `https://media.tenor.com/${path}.gif`;
          const token = wrapped ? `<${url}>` : url;
          expect(parseGifArgs(`${padding}${token}${padding}`)).toEqual({ url });
          expect(parseGifArgs(`${token} ${token}`)).toEqual({ error: 'usage' });
        },
      ),
    );
  });

  it('bubble results always carry valid style and tail', async () => {
    await fc.assert(
      fc.property(fc.string(), (x) => {
        const r = parseBubbleArgs(x);
        if ('error' in r) return;
        expect(['transparent', 'white']).toContain(r.style);
        expect(['left', 'right']).toContain(r.tail);
      }),
    );
  });

  it('valid token permutations parse to their values', async () => {
    const pick = (opts: string[]) => fc.constantFrom(...opts);
    await fc.assert(
      fc.property(
        fc.record({
          style: pick(['white', 'transparent', 'WHITE', 'Transparent']),
          tail: pick(['left', 'right', 'LEFT', 'Right']),
          source: pick([
            'https://media.tenor.com/a.gif',
            '<https://media.giphy.com/b.gif>',
            '<@123456789012345678>',
            '123456789012345678',
          ]),
        }),
        fc.shuffledSubarray(['style', 'tail', 'source'] as const),
        fc.constantFrom(' ', '  ', '\t', '\n'),
        (v, keys, sep) => {
          const r = parseBubbleArgs(keys.map((k) => v[k]).join(sep));
          expect(r).not.toHaveProperty('error');
          if ('error' in r) return;
          expect(r.style).toBe(keys.includes('style') ? v.style.toLowerCase() : 'transparent');
          expect(r.tail).toBe(keys.includes('tail') ? v.tail.toLowerCase() : 'left');
          if (keys.includes('source')) {
            expect(r.url ?? r.userId).toBeDefined();
          } else {
            expect(r.url).toBeUndefined();
            expect(r.userId).toBeUndefined();
          }
        },
      ),
    );
  });

  it('quote yields only a message link, a theme and a chain count, each from its own token', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string({ unit: 'binary' }), quoteTokens), (x) => {
        const r = parseQuoteArgs(x);
        if ('error' in r) return;
        const tokens = x.split(/\s+/).filter((t) => t.length > 0);
        // every word was used up by one field: never free text to attribute to anyone
        expect(tokens.length).toBe(
          (r.link === undefined ? 0 : 1) +
            (r.theme === undefined ? 0 : 1) +
            (r.chain === undefined ? 0 : 1),
        );
        if (r.link !== undefined) {
          expect(tokens).toContain(r.link);
          expect(parseMessageLink(r.link)).not.toBeNull();
        }
        if (r.theme !== undefined) expect(isQuoteThemeName(r.theme)).toBe(true);
        if (r.chain !== undefined) {
          expect(r.chain).toBeGreaterThanOrEqual(2);
          expect(r.chain).toBeLessThanOrEqual(limits.quoteChainMessages);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('quote accepts its tokens in any order and rejects any extra word', async () => {
    const snowflake = fc.bigInt({ min: 10n ** 16n, max: 10n ** 19n - 1n }).map(String);
    const word = fc
      .stringMatching(/^\S{1,20}$/)
      .filter((w) => 'error' in parseQuoteArgs(w) && !parseMessageLink(w));
    await fc.assert(
      fc.property(
        snowflake,
        snowflake,
        snowflake,
        fc.constantFrom('link', 'wrapped', 'pair', 'id'),
        fc.option(fc.constantFrom(...quoteThemeNames)),
        fc.boolean(),
        fc.option(fc.integer({ min: 2, max: limits.quoteChainMessages })),
        fc.boolean(),
        word,
        fc.nat(),
        fc.shuffledSubarray([0, 1, 2], { minLength: 3 }),
        (guild, channel, message, form, theme, themeForm, chain, upper, extra, at, order) => {
          const url = `https://discord.com/channels/${guild}/${channel}/${message}`;
          const link = {
            link: url,
            wrapped: `<${url}>`,
            pair: `${channel}-${message}`,
            id: message,
          }[form];
          const tokens = [link];
          if (theme !== null) tokens.push(themeForm ? `theme:${theme}` : theme);
          if (chain !== null) {
            tokens.push(chain === limits.quoteChainMessages ? 'chain' : `chain:${chain}`);
          }
          const cased = tokens.map((t) => (upper && t !== link ? t.toUpperCase() : t));
          const shuffled = order.flatMap((k) => (k < cased.length ? [cased[k] as string] : []));
          const expected = {
            link,
            ...(theme === null ? {} : { theme }),
            ...(chain === null ? {} : { chain }),
          };
          expect(parseQuoteArgs(` ${shuffled.join('  ')} `)).toEqual(expected);
          const withExtra = [...shuffled];
          withExtra.splice(at % (withExtra.length + 1), 0, extra);
          expect(parseQuoteArgs(withExtra.join(' '))).toEqual({ error: 'usage' });
        },
      ),
    );
  });
});
