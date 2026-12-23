import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parsePrefix, prefixRules } from '../src/features/settings/prefix.js';

const symbols = [...prefixRules.symbols];
const allowed = [...symbols, ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'];

describe('parsePrefix properties', () => {
  it('accepts exactly what it returns: trimmed, short, allowed characters, ending in a symbol', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 12 }), (input) => {
        const parsed = parsePrefix(input, '?');
        if (!parsed.ok) return;
        const prefix = parsed.prefix ?? '?';
        expect(prefix).toBe(input.trim());
        const chars = [...prefix];
        expect(chars.length).toBeGreaterThanOrEqual(1);
        expect(chars.length).toBeLessThanOrEqual(prefixRules.maxLength);
        for (const char of chars) expect(allowed).toContain(char);
        expect(symbols).toContain(chars.at(-1));
      }),
    );
  });

  it('accepts every prefix built from the allowed characters, padded with spaces', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...allowed), { maxLength: prefixRules.maxLength - 1 }),
        fc.constantFrom(...symbols),
        fc.string({ unit: fc.constantFrom(' ', '\t', '\n'), maxLength: 3 }),
        (body, last, pad) => {
          const prefix = [...body, last].join('');
          const parsed = parsePrefix(`${pad}${prefix}${pad}`, '?');
          expect(parsed).toEqual({ ok: true, prefix: prefix === '?' ? null : prefix });
        },
      ),
    );
  });

  it('refuses any prefix holding a character outside the allowed set', async () => {
    const outside = fc
      .string({ unit: 'binary', minLength: 1, maxLength: 1 })
      .filter((char) => !allowed.includes(char) && char.trim() !== '');
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...symbols), { maxLength: 2 }),
        outside,
        fc.constantFrom(...symbols),
        (before, bad, last) => {
          const parsed = parsePrefix([...before, bad, last].join(''), '?');
          expect(parsed.ok).toBe(false);
        },
      ),
    );
  });

  it('never stores the default', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...symbols), (prefix) => {
        expect(parsePrefix(prefix, prefix)).toEqual({ ok: true, prefix: null });
      }),
    );
  });
});
