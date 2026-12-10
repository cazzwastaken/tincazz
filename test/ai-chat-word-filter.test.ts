import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { aiChat, censor } from '../src/features/ai-chat/index.js';

describe('censor', () => {
  it('replaces slurs, plurals and disguises with blocks', () => {
    for (const text of ['faggot', 'Faggots', 'f4gg0t', 'f.a.g', 'niggerrr', 'N1GG4', 'ret​ard']) {
      const result = censor(`you ${text} you`);
      expect(result.count, text).toBe(1);
      expect(result.text, text).toMatch(/^you █+ you$/);
    }
  });

  it('counts every word and keeps the rest', () => {
    expect(censor('a fag, a coon, fine.')).toEqual({ text: 'a ███, a ████, fine.', count: 2 });
  });

  it('leaves words that only contain a filtered one alone', () => {
    const text = 'raccoon, Pakistan, assassin, classic, scunthorpe, a gold gap, cocktail';
    expect(censor(text)).toEqual({ text, count: 0 });
  });

  it('never changes text without a match, and never throws', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        const result = censor(text);
        if (result.count === 0) expect(result.text).toBe(text);
      }),
    );
  });

  it('removes the word however it is surrounded', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }).filter((s) => !/[\p{L}\p{N}]$/u.test(s)),
        fc.string({ maxLength: 20 }).filter((s) => !/^[\p{L}\p{N}]/u.test(s)),
        (before, after) => {
          expect(censor(`${before}faggot${after}`).text).not.toMatch(/faggot/i);
        },
      ),
    );
  });
});

describe('memory time to live', () => {
  it('is six hours', () => {
    expect(aiChat.memory.ttlMs).toBe(6 * 3_600_000);
  });
});
