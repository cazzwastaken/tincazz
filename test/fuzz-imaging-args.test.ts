import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  commandRemainder,
  parseAvatarArgs,
  parseBubbleArgs,
  parseGifArgs,
  parseImageTextArgs,
  parseMessageLink,
  parseQuoteArgs,
} from '../src/features/imaging/index.js';

describe('args fuzz', () => {
  it('never throws on any string', () => {
    fc.assert(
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

  it('avatar accepts one user ID or mention and nothing more', () => {
    fc.assert(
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

  it('gif accepts a single URL with optional angle brackets and surrounding whitespace', () => {
    fc.assert(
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

  it('bubble results always carry valid style and tail', () => {
    fc.assert(
      fc.property(fc.string(), (x) => {
        const r = parseBubbleArgs(x);
        if ('error' in r) return;
        expect(['transparent', 'white']).toContain(r.style);
        expect(['left', 'right']).toContain(r.tail);
      }),
    );
  });

  it('valid token permutations parse to their values', () => {
    const pick = (opts: string[]) => fc.constantFrom(...opts);
    fc.assert(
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

  it('quote yields nothing, a usage error or one token that is a message link', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (x) => {
        const r = parseQuoteArgs(x);
        if ('error' in r) return;
        if (r.link === undefined) {
          expect(x.trim()).toBe('');
          return;
        }
        // Only a whole message reference passes: never free text to attribute to anyone.
        expect(r.link).toBe(x.trim());
        expect(r.link).not.toMatch(/\s/);
        expect(parseMessageLink(r.link)).not.toBeNull();
      }),
    );
  });

  it('quote accepts every link form and rejects any extra word', () => {
    const snowflake = fc.bigInt({ min: 10n ** 16n, max: 10n ** 19n - 1n }).map(String);
    fc.assert(
      fc.property(
        snowflake,
        snowflake,
        snowflake,
        fc.constantFrom('link', 'wrapped', 'pair', 'id'),
        fc.stringMatching(/^\S{1,20}$/),
        (guild, channel, message, form, word) => {
          const url = `https://discord.com/channels/${guild}/${channel}/${message}`;
          const token = {
            link: url,
            wrapped: `<${url}>`,
            pair: `${channel}-${message}`,
            id: message,
          }[form];
          expect(parseQuoteArgs(` ${token} `)).toEqual({ link: token });
          expect(parseQuoteArgs(`${token} ${word}`)).toEqual({ error: 'usage' });
          expect(parseQuoteArgs(`${word} ${token}`)).toEqual({ error: 'usage' });
        },
      ),
    );
  });

  it('commandRemainder returns the text after the name', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }).filter((s) => /^\S+$/.test(s)),
        fc.string(),
        (rest, extra) => {
          const text = ` ${rest}${extra}`;
          expect(commandRemainder(`?caption${text}`, '?', 'caption')).toBe(text.trim());
        },
      ),
    );
  });
});
