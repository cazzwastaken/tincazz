import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { limits } from '../src/features/imaging/config.js';
import { ImagingError, messages } from '../src/features/imaging/errors.js';
import { layoutQuote, quoteCard, quoteMarkup, quoteText } from '../src/features/imaging/quote.js';
import { type MentionNames, noMentionNames } from '../src/features/imaging/text.js';

const texts = [
  fc.string(),
  fc.string({ unit: 'grapheme' }),
  fc.string({ unit: 'binary' }),
  fc.string({ maxLength: 900 }),
  fc
    .array(
      fc.constantFrom(
        ...'<>@#&!:|*_~`a01 \n\r\t',
        '||',
        '<@1>',
        '<@&2>',
        '<#3>',
        '```',
        '…',
        '█',
        '\u{0085}',
        '\u{2028}',
        '\u{200B}',
        '\u{200D}',
        '\u{202E}',
        '\u{E000}',
        '\u{E010}',
        '\u{1F600}',
      ),
      { maxLength: 400 },
    )
    .map((chars) => chars.join('')),
];

const names: MentionNames = {
  users: new Map([['1', 'ace of <spades>']]),
  roles: new Map([['2', 'mods\nteam']]),
  channels: new Map([['3', 'general']]),
};

function attempt(raw: string, mentionNames: MentionNames = noMentionNames): string | undefined {
  try {
    return quoteText(raw, mentionNames);
  } catch (error) {
    if (error instanceof ImagingError) {
      expect([messages.quoteNoText, messages.quoteTooLong]).toContain(error.message);
      return undefined;
    }
    throw error;
  }
}

describe('quoteText (property)', () => {
  it('never throws anything but an ImagingError, and respects the limits', async () => {
    await fc.assert(
      fc.property(fc.oneof(...texts), fc.boolean(), (raw, withNames) => {
        const text = attempt(raw, withNames ? names : noMentionNames);
        if (text === undefined) return;
        expect(text.length).toBeGreaterThan(0);
        expect([...text].length).toBeLessThanOrEqual(limits.quoteChars);
        const lines = text.split('\n');
        expect(lines.length).toBeLessThanOrEqual(limits.quoteLines);
        for (const line of lines) {
          expect(line).toBe(line.trim());
          expect(line.length).toBeGreaterThan(0);
          expect(line).not.toMatch(/\s{2}|\t/);
        }
        // no invisible or private-use leftovers
        expect(text).not.toMatch(/[\u{E000}-\u{E003}\u{200B}\u{202E}]/u);
      }),
      { numRuns: 400 },
    );
  });

  it('never shows what a spoiler hides', async () => {
    // the secret uses letters the surrounding text never does
    const plain = fc.string({ unit: fc.constantFrom(...'abc .,!?\n') });
    const secret = fc.string({ unit: fc.constantFrom(...'XYZ <@1>'), minLength: 1, maxLength: 40 });
    await fc.assert(
      fc.property(plain, secret, plain, fc.boolean(), (before, hidden, after, closed) => {
        const raw = `${before}||${hidden}${closed ? '||' : ''}${after}`;
        const text = attempt(raw, names);
        if (text === undefined || !closed) return;
        expect(text).not.toMatch(/[XYZ]|ace|spades/);
        expect(quoteMarkup(text)).not.toMatch(/[XYZ]|ace|spades|█/);
      }),
      { numRuns: 400 },
    );
  });

  it('is never cut: an accepted quote keeps every word of a plain text', async () => {
    const word = fc.string({ unit: fc.constantFrom(...'abcdefgh'), minLength: 1, maxLength: 12 });
    await fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 80 }), (words) => {
        const raw = words.join(' ');
        const text = attempt(raw);
        if ([...raw].length <= limits.quoteChars) expect(text).toBe(raw);
        else expect(text).toBeUndefined();
      }),
    );
  });

  it('escapes everything it puts in markup', async () => {
    await fc.assert(
      fc.property(fc.oneof(...texts), (raw) => {
        const text = attempt(raw, names);
        if (text === undefined) return;
        const markup = quoteMarkup(text);
        // only our own spans are tags
        const stripped = markup.replace(/<\/?span[^>]*>/g, '');
        expect(stripped).not.toMatch(/[<>]/);
        expect(stripped).not.toMatch(/&(?!amp;|lt;|gt;)/);
      }),
    );
  });
});

describe('layoutQuote (property)', () => {
  it('never places anything outside the card', async () => {
    const size = fc.record({
      width: fc.integer({ min: 1, max: 5000 }),
      height: fc.integer({ min: 1, max: 5000 }),
    });
    await fc.assert(
      fc.property(size, size, size, (q, s, m) => {
        const layout = layoutQuote(q, s, m);
        for (const box of [layout.quote, layout.signature, layout.meta]) {
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.top).toBeGreaterThanOrEqual(0);
          expect(box.left + box.width).toBeLessThanOrEqual(quoteCard.width);
          expect(box.top + box.height).toBeLessThanOrEqual(quoteCard.height);
        }
      }),
    );
  });
});
