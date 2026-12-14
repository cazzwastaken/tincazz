import type { Raster } from '../raster.js';
import { renderTextRaster } from '../raster.js';
import { escapeMarkup } from '../text.js';
import { alphaBounds, clamp, cropRaster, resizeRaster, valueNoise } from './draw.js';

/** RGB of a CSS hex colour (`#rrggbb`). */
export function hexRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** A raster recoloured to one solid colour, keeping its alpha (for drawing text in an ink). */
export function inked(raster: Raster, hex: string): Raster {
  const [r, g, b] = hexRgb(hex);
  const data = Buffer.from(raster.data);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  return { ...raster, data };
}

/**
 * Worn letterpress ink: the raster's alpha thinned by a fine noise sampled where it will be drawn
 * (`left`, `top` in a canvas `canvasWidth` wide), so the wear stays put across frames.
 */
export function wearInk(
  raster: Raster,
  noise: Float32Array,
  canvasWidth: number,
  left: number,
  top: number,
  strength: number,
): Raster {
  const data = Buffer.from(raster.data);
  const rows = noise.length / canvasWidth;
  for (let y = 0; y < raster.height; y++) {
    const cy = y + top;
    if (cy < 0 || cy >= rows) continue;
    for (let x = 0; x < raster.width; x++) {
      const cx = x + left;
      if (cx < 0 || cx >= canvasWidth) continue;
      const i = (y * raster.width + x) * 4 + 3;
      const n = noise[cy * canvasWidth + cx] ?? 1;
      data[i] = Math.round((data[i] ?? 0) * clamp(1 - strength + strength * n * 1.4, 0, 1));
    }
  }
  return { ...raster, data };
}

/**
 * User text (already sanitised) on one line in `font`, scaled down to fit `maxWidth` when it is
 * wider. Pango keeps the emoji fallback; nothing wraps, so a name stays one line.
 */
export async function oneLine(
  text: string,
  options: {
    font: string;
    fontfile?: string;
    color: string;
    maxWidth: number;
    markup?: (text: string, color: string) => string;
  },
): Promise<Raster> {
  const raster = await renderTextRaster((options.markup ?? plainMarkup)(text, options.color), {
    font: options.font,
    ...(options.fontfile === undefined ? {} : { fontfile: options.fontfile }),
    width: 8192,
  });
  const trimmed = trimRaster(raster);
  if (trimmed.width <= options.maxWidth) return trimmed;
  const scale = options.maxWidth / trimmed.width;
  return resizeRaster(trimmed, options.maxWidth, Math.max(1, trimmed.height * scale));
}

/**
 * Pango font description for display lines (names, rewards, subtitles): Barlow Condensed Black,
 * then Noto Sans and Noto Emoji. Barlow has no Cyrillic or Greek, and Pango's fallback would draw
 * them in thin Noto Sans Regular, so render these lines' text with {@link displayMarkup}.
 */
export function displayFont(sizePx: number): string {
  return `Barlow Condensed, Noto Sans, Noto Emoji, Black ${sizePx}`;
}

const heavyScripts =
  /[\p{Script=Cyrillic}\p{Script=Greek}][\p{Script=Cyrillic}\p{Script=Greek}\p{M}]*/gu;

/**
 * Pango markup of a line in a heavy display face (Barlow Condensed Black, DM Serif Display) in
 * `color`: Cyrillic and Greek runs, which neither face has, are set in Noto Sans SemiBold (the
 * heaviest bundled face that has them, upright: there is no italic) instead of the thin regular
 * face Pango's fallback would pick.
 */
export function displayMarkup(text: string, color: string): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(heavyScripts)) {
    out += escapeMarkup(text.slice(last, match.index));
    out += `<span font_family="Noto Sans" font_weight="semibold">${escapeMarkup(match[0])}</span>`;
    last = match.index + match[0].length;
  }
  out += escapeMarkup(text.slice(last));
  return `<span foreground="${color}">${out}</span>`;
}

const plainMarkup = (text: string, color: string) =>
  `<span foreground="${color}">${escapeMarkup(text)}</span>`;

/**
 * Distance from one line to the next in `font` as Pango lays it out, cached per font. Text rasters
 * are cropped to their ink, so this is measured as the growth from one line to two. A failed
 * measure is not cached, so the next call tries again. `render` is replaceable for tests.
 */
const lineAdvances = new Map<string, Promise<number>>();
export function lineAdvance(
  font: string,
  fontfile?: string,
  render: typeof renderTextRaster = renderTextRaster,
): Promise<number> {
  const key = `${font}|${fontfile ?? ''}`;
  const cached = lineAdvances.get(key);
  if (cached !== undefined) return cached;
  const options = { font, ...(fontfile === undefined ? {} : { fontfile }), width: 8192 };
  const advance = Promise.all([render('Ag', options), render('Ag\nAg', options)]).then(
    ([one, two]) => Math.max(1, two.height - one.height),
  );
  lineAdvances.set(key, advance);
  advance.catch(() => {
    if (lineAdvances.get(key) === advance) lineAdvances.delete(key);
  });
  return advance;
}

export interface TextStyle {
  /** Pango font description for a size in px */
  font: (sizePx: number) => string;
  fontfile?: string;
  color: string;
  /** markup of the text in the colour; plain escaped text by default */
  markup?: (text: string, color: string) => string;
}

/**
 * Sanitised text word-wrapped in `width` at `size` px, shrunk step by step until it takes at most
 * `maxLines` lines (down to `minSize`, then scaled to that height). Cropped to its ink on all sides.
 */
export async function textBlock(
  text: string,
  style: TextStyle,
  options: { size: number; minSize: number; width: number; maxLines: number },
): Promise<Raster> {
  let size = Math.max(1, Math.round(options.size));
  const minSize = Math.max(1, Math.min(size, Math.round(options.minSize)));
  for (;;) {
    const font = style.font(size);
    const raster = await renderTextRaster((style.markup ?? plainMarkup)(text, style.color), {
      font,
      ...(style.fontfile === undefined ? {} : { fontfile: style.fontfile }),
      width: Math.max(1, options.width),
    });
    const line = await lineAdvance(font, style.fontfile);
    // A line's ink is shorter than the advance, so n lines are at most n advances tall.
    const lines = Math.ceil(raster.height / line);
    if (lines <= options.maxLines) return inkBounds(raster);
    if (size <= minSize) {
      const ink = inkBounds(raster);
      const scale = (options.maxLines * line) / Math.max(1, raster.height);
      return resizeRaster(ink, Math.max(1, ink.width * scale), Math.max(1, ink.height * scale));
    }
    size = Math.max(minSize, Math.floor(size * 0.9));
  }
}

/**
 * A name in `width`: one line at `size` while it shrinks by no more than a quarter to fit, else
 * wrapped onto at most two lines at a smaller size, so a long name stays readable instead of
 * turning into a thin strip of tiny letters. Cropped to its ink.
 */
export async function fitName(
  text: string,
  style: TextStyle,
  options: { size: number; width: number },
): Promise<Raster> {
  const one = inkBounds(
    await renderTextRaster((style.markup ?? plainMarkup)(text, style.color), {
      font: style.font(Math.max(1, Math.round(options.size))),
      ...(style.fontfile === undefined ? {} : { fontfile: style.fontfile }),
      width: 8192,
    }),
  );
  if (one.width <= options.width) return one;
  const scale = options.width / one.width;
  if (scale >= 0.75) return resizeRaster(one, options.width, Math.max(1, one.height * scale));
  const block = await textBlock(text, style, {
    size: options.size * 0.72,
    minSize: options.size * 0.45,
    width: options.width,
    maxLines: 2,
  });
  // One unbreakable word can still be wider than the box.
  if (block.width <= options.width) return block;
  const shrink = options.width / block.width;
  return resizeRaster(block, options.width, Math.max(1, block.height * shrink));
}

/** A raster cropped to the rows and columns that have ink. */
export function inkBounds(raster: Raster): Raster {
  const box = alphaBounds(raster);
  return box ? cropRaster(raster, box) : { data: Buffer.alloc(4), width: 1, height: 1 };
}

/** A raster cropped to the columns that have ink (Pango centres text in its full width). */
export function trimRaster(raster: Raster): Raster {
  let left = raster.width;
  let right = -1;
  for (let y = 0; y < raster.height; y++) {
    for (let x = 0; x < raster.width; x++) {
      if ((raster.data[(y * raster.width + x) * 4 + 3] ?? 0) === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  if (right < 0) return { data: Buffer.alloc(4), width: 1, height: 1 };
  const width = right - left + 1;
  const data = Buffer.alloc(width * raster.height * 4);
  for (let y = 0; y < raster.height; y++) {
    const s = (y * raster.width + left) * 4;
    raster.data.copy(data, y * width * 4, s, s + width * 4);
  }
  return { data, width, height: raster.height };
}

/**
 * The inset of a torn paper edge at each position along a side `length` px long: a jagged line
 * between 0 and `depth` px, seeded.
 */
export function tornEdge(length: number, depth: number, seed: number): Float32Array {
  const coarse = valueNoise(length, 1, Math.max(4, depth * 3), seed);
  const fine = valueNoise(length, 1, 2, seed + 1);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = depth * (0.55 * (coarse[i] ?? 0) + 0.45 * (fine[i] ?? 0));
  }
  return out;
}
