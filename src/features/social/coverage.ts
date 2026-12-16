import { readFileSync } from 'node:fs';
import {
  captionFontFile,
  emojiFontFile,
  messageFontFiles,
  scriptFontFiles,
} from '../imaging/fonts.js';
import { graphemes } from '../ui/names.js';

/**
 * Which names the cards can draw. Production has only the bundled fonts (Barlow Condensed, Noto
 * Sans for Latin, Cyrillic and Greek, Noto Sans for CJK, Arabic, Hebrew, Thai, the Indic scripts
 * and others (`scriptFontFiles`), and the monochrome Noto Emoji), so a script none of them has, a
 * flag or a ZWJ family would come out as boxes or blobs. The message text carries every name as
 * written; a card leaves out what it cannot draw.
 */

/** The code points a TrueType/OpenType font maps (its `cmap`, formats 4 and 12). */
export function fontCodePoints(font: Buffer): Set<number> {
  const points = new Set<number>();
  const tables = font.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < tables; i++) {
    const record = 12 + i * 16;
    if (font.toString('latin1', record, record + 4) === 'cmap') {
      cmap = font.readUInt32BE(record + 8);
    }
  }
  if (cmap < 0) return points;
  const subtables = font.readUInt16BE(cmap + 2);
  for (let i = 0; i < subtables; i++) {
    const offset = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    const format = font.readUInt16BE(offset);
    if (format === 4) {
      const segments = font.readUInt16BE(offset + 6) / 2;
      const ends = offset + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const rangeOffsets = deltas + segments * 2;
      for (let s = 0; s < segments; s++) {
        const end = font.readUInt16BE(ends + s * 2);
        const start = font.readUInt16BE(starts + s * 2);
        const delta = font.readInt16BE(deltas + s * 2);
        const rangeOffset = font.readUInt16BE(rangeOffsets + s * 2);
        for (let code = start; code <= end && code !== 0xffff; code++) {
          let glyph: number;
          if (rangeOffset === 0) {
            glyph = (code + delta) & 0xffff;
          } else {
            const at = rangeOffsets + s * 2 + rangeOffset + (code - start) * 2;
            const raw = font.readUInt16BE(at);
            glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
          }
          if (glyph !== 0) points.add(code);
        }
      }
    } else if (format === 12) {
      const groups = font.readUInt32BE(offset + 12);
      for (let g = 0; g < groups; g++) {
        const group = offset + 16 + g * 12;
        const start = font.readUInt32BE(group);
        const end = font.readUInt32BE(group + 4);
        if (font.readUInt32BE(group + 8) === 0 && start === end) continue;
        for (let code = start; code <= end; code++) points.add(code);
      }
    }
  }
  return points;
}

const zwj = 0x200d;
/** ZWNJ: a format character text shaping draws as nothing (Persian and Indic names use it). */
const zwnj = 0x200c;
/** Variation selectors (text or emoji presentation): drawn as nothing, never need a glyph. */
const presentation = (code: number) => code === 0xfe0e || code === 0xfe0f;
/** Sequences the monochrome emoji font has no single glyph for: flags, skin tones, keycaps, tags. */
const sequencePart = (code: number) =>
  (code >= 0x1f1e6 && code <= 0x1f1ff) ||
  (code >= 0x1f3fb && code <= 0x1f3ff) ||
  code === 0x20e3 ||
  (code >= 0xe0020 && code <= 0xe007f);

/**
 * Whether the fonts draw one grapheme as itself: every code point mapped (presentation selectors
 * and ZWNJ aside), and no emoji sequence (ZWJ joins, flags, skin tones, keycaps, tag flags) they would
 * break into pieces. A space always draws.
 */
export function drawsGrapheme(grapheme: string, has: (code: number) => boolean): boolean {
  const codes = Array.from(grapheme, (char) => char.codePointAt(0) ?? 0).filter(
    (code) => !presentation(code),
  );
  if (codes.some(sequencePart)) return false;
  if (codes.includes(zwj)) {
    // A ZWJ between letters (some scripts use it) is fine; between emoji it makes a sequence.
    if (codes.filter((code) => code !== zwj).length > 1) return false;
  }
  return codes.every((code) => code === zwj || code === zwnj || code === 0x20 || has(code));
}

/**
 * An emoji (a flag, a keycap such as 1️⃣): decoration in a name, so one the fonts cannot draw can
 * be dropped. A plain digit, `#` or `*` is not one (`\p{Emoji}` would match those).
 */
function emoji(grapheme: string): boolean {
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(grapheme);
}

/**
 * `name` as a card can draw it: unchanged when every grapheme draws; without the emoji the fonts
 * cannot draw (decoration: a ZWJ family, a flag, a keycap); `null` (leave the name off) when a letter or
 * other character cannot be drawn (dropping it would garble the name) or nothing visible is left.
 */
export function drawableName(name: string, has: (code: number) => boolean): string | null {
  const parts = graphemes(name);
  const missing = parts.filter((part) => !drawsGrapheme(part, has));
  if (missing.length === 0) return name.trim().length > 0 ? name : null;
  if (!missing.every(emoji)) return null;
  const text = parts
    .filter((part) => drawsGrapheme(part, has))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0 ? text : null;
}

let bundled: Set<number> | undefined;

/** Whether a bundled font (caption, message or emoji) maps `code`. Reads the fonts once. */
export function bundledFontsHave(code: number): boolean {
  bundled ??= new Set(
    [captionFontFile, ...messageFontFiles, emojiFontFile, ...scriptFontFiles].flatMap((file) => [
      ...fontCodePoints(readFileSync(file)),
    ]),
  );
  return bundled.has(code);
}

/** `drawableName` with the bundled fonts. */
export function cardName(name: string): string | null {
  return drawableName(name, bundledFontsHave);
}
