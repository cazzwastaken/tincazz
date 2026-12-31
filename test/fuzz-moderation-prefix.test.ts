import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  parsePrefixChannel,
  parsePrefixMember,
  scanPrefix,
  tokenizePrefix,
} from '../src/features/moderation/prefix-args.js';

const userId = '100000000000000006';
/** Words with no whitespace, quotes or flag prefixes, and ones every plain object has. */
const word = fc.oneof(
  { weight: 4, arbitrary: fc.stringMatching(/^[a-z0-9.,!?#]{1,8}$/u) },
  fc.constantFrom('constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'),
);
/** Two hyphens, or the one long dash some keyboards turn them into. */
const dashes = fc.constantFrom('--', '—', '–');
const flagNames = [
  'duration',
  'delete-hours',
  'author',
  'channel',
  'notify',
  'no-notify',
  'include-reason',
  'no-include-reason',
  'active-warnings',
];
const quote = fc.constantFrom(['"', '"'], ['“', '”']);

describe('prefix parser properties', () => {
  it('never throws, and every token sits inside the line', async () => {
    await fc.assert(
      fc.property(fc.string(), (line) => {
        for (const token of scanPrefix(line).tokens) {
          expect(token.start).toBeGreaterThanOrEqual(0);
          expect(token.end).toBeLessThanOrEqual(line.length);
          expect(token.start).toBeLessThan(token.end);
        }
        parsePrefixMember('warn', line);
        parsePrefixChannel('purge', line);
        parsePrefixChannel('purge', `until ${line}`);
      }),
    );
  });

  it('keeps a quoted segment as one token, whichever quote pair wraps it', async () => {
    await fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 5 }), quote, (words, [open, close]) => {
        const inner = words.join(' ');
        expect(tokenizePrefix(`${open}${inner}${close} tail`)).toEqual([inner, 'tail']);
      }),
    );
  });

  it('reads the flags that follow a quoted reason, in any quote style', async () => {
    await fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 4 }), quote, (words, [open, close]) => {
        const reason = words.join(' ');
        const parsed = parsePrefixMember('ban', `${userId} ${open}${reason}${close} --duration 7d`);
        expect(parsed.ok && parsed.value).toMatchObject({ text: reason, duration: '7d' });
      }),
    );
  });

  it('reads a flag the same way whichever dashes start it, and leaves none in the reason', async () => {
    await fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 4 }), dashes, (words, dash) => {
        const reason = words.join(' ');
        const parsed = parsePrefixMember('ban', `${userId} ${reason} ${dash}duration 7d`);
        expect(parsed.ok && parsed.value).toMatchObject({ text: reason, duration: '7d' });
      }),
    );
  });

  it('refuses an unknown unquoted flag, and keeps the same text when it is quoted', async () => {
    const unknown = fc.stringMatching(/^[a-z][a-z-]{0,15}$/u).filter((n) => !flagNames.includes(n));
    await fc.assert(
      fc.property(fc.oneof(unknown, fc.constant('constructor')), quote, (name, [open, close]) => {
        expect(parsePrefixMember('ban', `${userId} spam --${name} 7d`).ok).toBe(false);
        expect(parsePrefixChannel('lock', `spam --${name}`).ok).toBe(false);
        const quoted = `spam ${open}--${name}${close} 7d`;
        const parsed = parsePrefixMember('ban', `${userId} ${quoted}`);
        expect(parsed.ok && parsed.value.text).toBe(quoted);
      }),
    );
  });

  it('accepts a delete-hours value only when it is one of the choices', async () => {
    await fc.assert(
      fc.property(fc.nat(1000), (hours) => {
        const parsed = parsePrefixMember('ban', `${userId} spam --delete-hours ${hours}`);
        expect(parsed.ok).toBe([0, 1, 24, 168].includes(hours));
      }),
    );
  });

  it('keeps a plain reason verbatim whatever its spacing', async () => {
    await fc.assert(
      fc.property(fc.array(word, { minLength: 2, maxLength: 6 }), (words) => {
        const reason = words.join(' ');
        const parsed = parsePrefixMember('warn', `${userId} ${reason}`);
        expect(parsed.ok && parsed.value.text).toBe(reason);
      }),
    );
  });
});
