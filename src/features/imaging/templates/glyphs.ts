import { readFileSync } from 'node:fs';
import {
  captionFontFile,
  emojiFontFile,
  messageFontFiles,
  quoteFontFile,
  scriptFontFiles,
  signatureFontFile,
} from '../fonts.js';

/**
 * The code points a TrueType/OpenType font maps to glyphs, read from its `cmap` table (the Unicode
 * subtables: format 4 for the BMP, format 12 for the full range).
 */
export function cmapCodePoints(font: Buffer): Set<number> {
  const points = new Set<number>();
  const tables = font.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < tables; i++) {
    const record = 12 + i * 16;
    if (font.toString('latin1', record, record + 4) === 'cmap')
      cmap = font.readUInt32BE(record + 8);
  }
  if (cmap < 0) return points;
  const subtables = font.readUInt16BE(cmap + 2);
  for (let i = 0; i < subtables; i++) {
    const platform = font.readUInt16BE(cmap + 4 + i * 8);
    const encoding = font.readUInt16BE(cmap + 6 + i * 8);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (!unicode) continue;
    const at = cmap + font.readUInt32BE(cmap + 8 + i * 8);
    const format = font.readUInt16BE(at);
    if (format === 4) readFormat4(font, at, points);
    else if (format === 12) readFormat12(font, at, points);
  }
  return points;
}

function readFormat4(font: Buffer, at: number, points: Set<number>): void {
  const segments = font.readUInt16BE(at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const offsets = deltas + segments * 2;
  for (let s = 0; s < segments; s++) {
    const end = font.readUInt16BE(ends + s * 2);
    const start = font.readUInt16BE(starts + s * 2);
    const delta = font.readUInt16BE(deltas + s * 2);
    const offset = font.readUInt16BE(offsets + s * 2);
    for (let c = start; c <= end && c !== 0xffff; c++) {
      let glyph: number;
      if (offset === 0) glyph = (c + delta) & 0xffff;
      else {
        const index = offsets + s * 2 + offset + (c - start) * 2;
        glyph = font.readUInt16BE(index);
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph !== 0) points.add(c);
    }
  }
}

function readFormat12(font: Buffer, at: number, points: Set<number>): void {
  const groups = font.readUInt32BE(at + 12);
  for (let g = 0; g < groups; g++) {
    const group = at + 16 + g * 12;
    const start = font.readUInt32BE(group);
    const end = font.readUInt32BE(group + 4);
    const glyph = font.readUInt32BE(group + 8);
    for (let c = start; c <= end; c++) if (glyph + (c - start) !== 0) points.add(c);
  }
}

/** Every bundled face, the only fonts the production image has (see the Dockerfile). */
export const bundledFontFiles = [
  captionFontFile,
  emojiFontFile,
  ...messageFontFiles,
  quoteFontFile,
  signatureFontFile,
  ...scriptFontFiles,
] as const;

let covered: Set<number> | undefined;

/**
 * Code points some bundled face draws. Pango falls back across every registered face, so a code
 * point in any of them renders; anything else becomes a missing-glyph box.
 */
export function bundledCodePoints(): ReadonlySet<number> {
  if (covered === undefined) {
    const all = new Set<number>();
    for (const file of bundledFontFiles)
      for (const c of cmapCodePoints(readFileSync(file))) all.add(c);
    covered = all;
  }
  return covered;
}

const zwj = 0x200d;

/** Characters that draw nothing themselves, so need no glyph: joiners, variation selectors, tags. */
function ignorable(code: number): boolean {
  return (
    code === 0x200c ||
    code === 0x200d ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0xe0020 && code <= 0xe007f) ||
    (code >= 0xe0100 && code <= 0xe01ef)
  );
}

const isRegional = (code: number) => code >= 0x1f1e6 && code <= 0x1f1ff;
const isSkinTone = (code: number) => code >= 0x1f3fb && code <= 0x1f3ff;

/**
 * One grapheme as the bundled fonts can draw it, or '' when they cannot. The monochrome emoji font
 * has no colour sequences, so they are cut to something it shows cleanly instead of a blob of
 * parts: a ZWJ sequence to its first emoji, a flag to a plain flag, a skin tone or keycap to its
 * base.
 */
export function drawableGrapheme(grapheme: string, points: ReadonlySet<number>): string {
  if (/^\s+$/u.test(grapheme)) return grapheme;
  let codes = [...grapheme].map((c) => c.codePointAt(0) ?? 0);
  if (codes.length > 1 && codes.every(isRegional)) codes = [0x1f3f3];
  else if (codes[0] === 0x1f3f4 && codes.length > 1 && codes.slice(1).every(ignorable)) {
    codes = [0x1f3f4]; // a subdivision flag (England, Scotland...): a black flag and tags
  }
  // A ZWJ between emoji makes a colour sequence; inside a letter (Sinhala, Devanagari) it is part
  // of the script and stays.
  const join = codes.indexOf(zwj);
  if (join > 0 && /\p{Extended_Pictographic}/u.test(grapheme)) codes = codes.slice(0, join);
  if (codes.length > 1) codes = codes.filter((c) => !isSkinTone(c) && c !== 0x20e3);
  // Variation selectors stay (VS16 asks Pango for the emoji face) but need no glyph.
  const drawn = codes.filter((c) => !ignorable(c));
  if (drawn.length === 0 || !drawn.every((c) => points.has(c))) return '';
  return String.fromCodePoint(...codes);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * `text` with every grapheme the bundled fonts cannot draw left out (a script no bundled face has
 * would be boxes) and colour emoji sequences simplified ({@link drawableGrapheme}). Spaces are
 * collapsed and the ends trimmed; lines are kept.
 */
export function drawableText(text: string, points = bundledCodePoints()): string {
  let out = '';
  for (const { segment } of graphemes.segment(text)) out += drawableGrapheme(segment, points);
  return out
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}
