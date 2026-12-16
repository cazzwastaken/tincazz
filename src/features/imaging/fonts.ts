import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

export const captionFontFile = fileURLToPath(
  new URL('../../../assets/fonts/BarlowCondensed-Black.ttf', import.meta.url),
);
export const emojiFontFile = fileURLToPath(
  new URL('../../../assets/fonts/NotoEmoji.ttf', import.meta.url),
);
/**
 * Noto Sans for message screenshots: the regular face for text, semibold for names, and italic for
 * the static quote's `- Name` (a face of its own, so it never depends on a synthesised oblique).
 */
export const messageFontFiles = [
  fileURLToPath(new URL('../../../assets/fonts/NotoSans-Regular.ttf', import.meta.url)),
  fileURLToPath(new URL('../../../assets/fonts/NotoSans-SemiBold.ttf', import.meta.url)),
  fileURLToPath(new URL('../../../assets/fonts/NotoSans-Italic.ttf', import.meta.url)),
] as const;

const fontFile = (name: string) =>
  fileURLToPath(new URL(`../../../assets/fonts/${name}`, import.meta.url));

/**
 * Noto Sans for the scripts the faces above lack, so names and text in them draw instead of boxes:
 * Pango falls back to any registered face that has the glyph. Production has no other fonts. The
 * CJK faces are the region subsets: SC has Han, kana and Latin, KR adds Hangul.
 */
export const scriptFontFiles = [
  'NotoSansArabic-Regular.ttf',
  'NotoSansArmenian-Regular.ttf',
  'NotoSansBengali-Regular.ttf',
  'NotoSansDevanagari-Regular.ttf',
  'NotoSansEthiopic-Regular.ttf',
  'NotoSansGeorgian-Regular.ttf',
  'NotoSansGujarati-Regular.ttf',
  'NotoSansGurmukhi-Regular.ttf',
  'NotoSansHebrew-Regular.ttf',
  'NotoSansKannada-Regular.ttf',
  'NotoSansKhmer-Regular.ttf',
  'NotoSansLao-Regular.ttf',
  'NotoSansMalayalam-Regular.ttf',
  'NotoSansMyanmar-Regular.ttf',
  'NotoSansSinhala-Regular.ttf',
  'NotoSansTamil-Regular.ttf',
  'NotoSansTelugu-Regular.ttf',
  'NotoSansThai-Regular.ttf',
  'NotoSansSC-Regular.otf',
  'NotoSansKR-Regular.otf',
].map(fontFile);

/** DM Serif Display Italic, the text of a quote poster. */
export const quoteFontFile = fileURLToPath(
  new URL('../../../assets/fonts/DMSerifDisplay-Italic.ttf', import.meta.url),
);
/** Great Vibes, the handwritten signature under a quote. */
export const signatureFontFile = fileURLToPath(
  new URL('../../../assets/fonts/GreatVibes-Regular.ttf', import.meta.url),
);

/** Pango font description: the comma form falls back to Noto Emoji for emoji glyphs. */
export function captionFont(sizePx: number): string {
  return `Barlow Condensed, Noto Emoji, Black ${sizePx}`;
}

/** Pango font description of message text, with the same emoji fallback. */
export function messageFont(sizePx: number): string {
  return `Noto Sans, Noto Emoji ${sizePx}`;
}

/**
 * Pango font description of a quote: DM Serif Display Italic, then Noto Sans for glyphs it lacks
 * and Noto Emoji for emoji (after Noto Sans, so digits and `#` stay out of the emoji font).
 */
export function quoteFont(sizePx: number): string {
  return `DM Serif Display, Noto Sans, Noto Emoji, Italic ${sizePx}`;
}

/** Pango font description of a quote's signature, with the same fallbacks. */
export function signatureFont(sizePx: number): string {
  return `Great Vibes, Noto Sans, Noto Emoji ${sizePx}`;
}

let fontsReady: Promise<void> | undefined;

/**
 * Renders a throwaway glyph with each extra font file once, so fontconfig registers Noto Emoji
 * (the fallback of every caption), the message, quote and script fonts for later renders.
 */
export function ensureFonts(): Promise<void> {
  fontsReady ??= (async () => {
    for (const fontfile of [
      emojiFontFile,
      ...messageFontFiles,
      quoteFontFile,
      signatureFontFile,
      ...scriptFontFiles,
    ]) {
      await sharp({ text: { text: '😀', fontfile, rgba: true, dpi: 72 } })
        .png()
        .toBuffer();
    }
  })();
  return fontsReady;
}
