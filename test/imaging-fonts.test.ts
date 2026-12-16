import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
// The quote fonts are imported from their module, so this test does not depend on the barrel.
import {
  quoteFont,
  quoteFontFile,
  signatureFont,
  signatureFontFile,
} from '../src/features/imaging/fonts.js';
import {
  captionFont,
  captionFontFile,
  emojiFontFile,
  ensureFonts,
  messageFont,
  messageFontFiles,
} from '../src/features/imaging/index.js';

/** Renders `text` in `font` and returns the raw pixels, to compare faces. */
async function draw(text: string, font: string): Promise<Buffer> {
  await ensureFonts();
  return sharp({ text: { text, font, rgba: true, dpi: 72 } })
    .raw()
    .toBuffer();
}

describe('imaging fonts', () => {
  it('font files exist', () => {
    expect(existsSync(captionFontFile)).toBe(true);
    expect(existsSync(emojiFontFile)).toBe(true);
    for (const file of messageFontFiles) expect(existsSync(file)).toBe(true);
    expect(existsSync(quoteFontFile)).toBe(true);
    expect(existsSync(signatureFontFile)).toBe(true);
  });

  it('bundles no italic face: the classic quote falls back to a slanted Noto Sans', async () => {
    // A real Noto Sans Italic would replace the slanted regular in quoteFont's fallback
    // (Cyrillic, Greek...), changing what the classic theme draws.
    const { readdirSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    expect(
      readdirSync(dirname(captionFontFile)).filter((f) => /italic/i.test(f) && /^Noto/.test(f)),
    ).toEqual([]);
  });

  it('quote fonts fall back to Noto Sans, then Noto Emoji', () => {
    expect(quoteFont(30)).toBe('DM Serif Display, Noto Sans, Noto Emoji, Italic 30');
    expect(signatureFont(30)).toBe('Great Vibes, Noto Sans, Noto Emoji 30');
  });

  it('draws quotes and signatures in the bundled faces, not a fallback', async () => {
    // a family fontconfig does not know falls back to some default; the real faces differ from it
    const fallback = await draw('Quote me', 'No Such Family Anywhere, Italic 30');
    const quote = await draw('Quote me', quoteFont(30));
    const signature = await draw('Quote me', signatureFont(30));
    expect(quote.equals(fallback)).toBe(false);
    expect(signature.equals(fallback)).toBe(false);
    expect(signature.equals(quote)).toBe(false);
    // and they are not just Noto Sans, the first fallback
    const noto = await draw('Quote me', 'Noto Sans, Italic 30');
    expect(quote.equals(noto)).toBe(false);
    expect((await draw('Quote me', 'Noto Sans 30')).equals(signature)).toBe(false);
  });

  it('messageFont falls back to Noto Emoji too', () => {
    expect(messageFont(16)).toBe('Noto Sans, Noto Emoji 16');
  });

  it('captionFont uses the comma form', () => {
    expect(captionFont(40)).toBe('Barlow Condensed, Noto Emoji, Black 40');
  });

  it('renders caption text with the bundled font', async () => {
    await ensureFonts();
    const { info } = await sharp({
      text: {
        text: 'HELLO',
        font: captionFont(40),
        fontfile: captionFontFile,
        rgba: true,
        dpi: 72,
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });
    expect(info.height).toBeGreaterThan(20);
    expect(info.height).toBeLessThan(70);
    expect(info.width).toBeGreaterThan(60);
  });

  it('ensureFonts is idempotent', () => {
    expect(ensureFonts()).toBe(ensureFonts());
  });
});
