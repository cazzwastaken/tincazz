import * as fc from 'fast-check';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { sniffImage } from '../src/features/imaging/fetch.js';
import {
  columnLeftFor,
  composeQuote,
  layoutQuote,
  metaMarkup,
  type QuoteParts,
  quoteCard,
  quoteMarkup,
  signatureMarkup,
} from '../src/features/imaging/quote.js';
import {
  contrastRatio,
  defaultQuoteTheme,
  hexRgb,
  isQuoteThemeName,
  nextQuoteTheme,
  quoteThemeNames,
  quoteThemes,
  randomQuoteTheme,
  relativeLuminance,
} from '../src/features/imaging/quote-themes.js';
import { noMentionNames } from '../src/features/imaging/text.js';
import { makePng } from './support/images.js';

describe('theme list', () => {
  it('ships 6 to 10 themes, classic first and the default', () => {
    expect(quoteThemeNames.length).toBeGreaterThanOrEqual(6);
    expect(quoteThemeNames.length).toBeLessThanOrEqual(10);
    expect(quoteThemeNames[0]).toBe('classic');
    expect(defaultQuoteTheme).toBe('classic');
  });

  it('has short lowercase names and labels that fit a slash choice', () => {
    for (const name of quoteThemeNames) {
      const theme = quoteThemes[name];
      expect(name).toMatch(/^[a-z]{3,12}$/);
      expect(theme.label.length).toBeLessThanOrEqual(25);
      expect(theme.background.length).toBeGreaterThanOrEqual(1);
      for (const color of [
        ...theme.background,
        theme.quote,
        theme.signature,
        theme.meta,
        theme.spoiler,
        theme.placeholder.figure,
        theme.placeholder.backdrop,
      ]) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it('keeps every text colour readable on every background stop (WCAG >= 4.5)', () => {
    for (const name of quoteThemeNames) {
      const theme = quoteThemes[name];
      for (const stop of theme.background) {
        for (const key of ['quote', 'signature', 'meta'] as const) {
          expect(
            contrastRatio(theme[key], stop),
            `${name} ${key} on ${stop}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('keeps the classic look exactly as it was', () => {
    expect(quoteThemes.classic).toMatchObject({
      background: ['#000000'],
      quote: '#f3f0ea',
      signature: '#e6e1d6',
      meta: '#8c8c8c',
      spoiler: '#2e2e2e',
      avatar: { kind: 'greyscale' },
      avatarSide: 'left',
      dust: { color: [226, 192, 122], blend: 'lighten' },
    });
    expect(quoteMarkup('hi')).toBe(quoteMarkup('hi', quoteThemes.classic));
    expect(signatureMarkup('a')).toContain('#e6e1d6');
    expect(metaMarkup('a', 0)).toContain('#8c8c8c');
  });

  it('draws the text in the theme colours', () => {
    const neon = quoteThemes.neon;
    expect(quoteMarkup('a ██ b', neon)).toContain(`foreground="${neon.quote}"`);
    expect(quoteMarkup('a ██ b', neon)).toContain(`background="${neon.spoiler}"`);
    expect(signatureMarkup('a', neon)).toContain(neon.signature);
    expect(metaMarkup('a', 0, neon)).toContain(neon.meta);
  });
});

describe('contrast', () => {
  it('matches the WCAG reference values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(relativeLuminance('#ff0000')).toBeCloseTo(0.2126, 4);
    expect(hexRgb('#0a1b2c')).toEqual([10, 27, 44]);
  });

  it('is symmetric and between 1 and 21', async () => {
    const hex = fc
      .array(fc.integer({ min: 0, max: 255 }), { minLength: 3, maxLength: 3 })
      .map((c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`);
    await fc.assert(
      fc.property(hex, hex, (a, b) => {
        const ratio = contrastRatio(a, b);
        expect(ratio).toBeCloseTo(contrastRatio(b, a), 10);
        expect(ratio).toBeGreaterThanOrEqual(1);
        expect(ratio).toBeLessThanOrEqual(21 + 1e-9);
      }),
    );
  });
});

describe('theme cycling', () => {
  it('visits every theme once before coming back', () => {
    const seen = new Set<string>();
    let theme = defaultQuoteTheme;
    for (let i = 0; i < quoteThemeNames.length; i++) {
      seen.add(theme);
      theme = nextQuoteTheme(theme);
    }
    expect(seen.size).toBe(quoteThemeNames.length);
    expect(theme).toBe(defaultQuoteTheme);
  });

  it('surprises with another valid theme, whatever the random number', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...quoteThemeNames),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (current, r) => {
          const picked = randomQuoteTheme(current, () => r);
          expect(isQuoteThemeName(picked)).toBe(true);
          expect(picked).not.toBe(current);
        },
      ),
    );
  });

  it('recognises only theme names', () => {
    expect(isQuoteThemeName('sunset')).toBe(true);
    for (const value of ['', 'Sunset', 'constructor', 'toString', '__proto__']) {
      expect(isQuoteThemeName(value)).toBe(false);
    }
  });
});

describe('avatar side', () => {
  it('puts the text column on the side away from the avatar', () => {
    expect(columnLeftFor('left')).toBe(quoteCard.columnLeft);
    const right = columnLeftFor('right');
    expect(right + quoteCard.columnWidth).toBeLessThanOrEqual(
      quoteCard.width - quoteCard.avatarSize + 20,
    );
    const layout = layoutQuote(
      { width: 200, height: 100 },
      { width: 120, height: 40 },
      { width: 100, height: 14 },
      'right',
    );
    const centre = right + quoteCard.columnWidth / 2;
    expect(Math.abs(layout.quote.left + layout.quote.width / 2 - centre)).toBeLessThanOrEqual(1);
  });
});

const parts = (over: Partial<QuoteParts> = {}): QuoteParts => ({
  name: 'cazz',
  username: 'cazzwastaken',
  createdTimestamp: Date.UTC(2026, 5, 1),
  text: 'ship it, we fix it in ||prod|| 🚀',
  names: noMentionNames,
  avatar: null,
  ...over,
});

/** The average colour of a rectangle of the first frame. */
async function average(
  gif: Buffer,
  box: { left: number; top: number; width: number; height: number },
) {
  const { data, info } = await sharp(gif, { page: 0 }).extract(box).raw().toBuffer({
    resolveWithObject: true,
  });
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += info.channels) {
    for (let c = 0; c < 3; c++) sum[c] = (sum[c] ?? 0) + (data[i + c] ?? 0);
  }
  const n = data.length / info.channels;
  return sum.map((v) => v / n) as [number, number, number];
}

describe('composeQuote in every theme', () => {
  it('is the classic look when no theme is given', async () => {
    const avatar = await makePng({ width: 64, height: 64 });
    const plain = await composeQuote(parts({ avatar }));
    const classic = await composeQuote(parts({ avatar }), { theme: 'classic' });
    expect(plain.gif.equals(classic.gif)).toBe(true);
  }, 30_000);

  it.each(quoteThemeNames)(
    'renders %s on its background, with the avatar on its side',
    async (name) => {
      const theme = quoteThemes[name];
      const avatar = await makePng({ width: 128, height: 128 });
      const result = await composeQuote(parts({ avatar }), { theme: name });
      expect(sniffImage(result.gif)).toBe('gif');
      expect(result.step).toBe(0);
      const meta = await sharp(result.gif).metadata();
      expect(meta.width).toBe(quoteCard.width);
      // the static theme is one still frame; every other one animates
      if ('still' in theme) expect(meta.pages ?? 1).toBe(1);
      else expect(meta.pages).toBeGreaterThan(1);
      // the corner away from the avatar shows the end of the gradient there: the last stop at the
      // bottom right, the first at the top left
      const corner =
        theme.avatarSide === 'left'
          ? { left: quoteCard.width - 12, top: quoteCard.height - 12, width: 8, height: 8 }
          : { left: 4, top: 4, width: 8, height: 8 };
      const last = theme.background[theme.background.length - 1] as string;
      const first = theme.background[0] as string;
      const expected = hexRgb(theme.avatarSide === 'left' ? last : first);
      const seen = await average(result.gif, corner);
      // a gradient's corner is near its end stop; allow for dithering and dust
      for (let c = 0; c < 3; c++)
        expect(Math.abs((seen[c] ?? 0) - (expected[c] ?? 0))).toBeLessThan(40);
    },
    30_000,
  );
});
