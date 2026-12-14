import type { Raster } from '../raster.js';
import { renderTextRaster } from '../raster.js';
import { escapeMarkup } from '../text.js';
import { clamp, resizeRaster, valueNoise } from './draw.js';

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
  options: { font: string; fontfile?: string; color: string; maxWidth: number },
): Promise<Raster> {
  const raster = await renderTextRaster(
    `<span foreground="${options.color}">${escapeMarkup(text)}</span>`,
    {
      font: options.font,
      ...(options.fontfile === undefined ? {} : { fontfile: options.fontfile }),
      width: 8192,
    },
  );
  const trimmed = trimRaster(raster);
  if (trimmed.width <= options.maxWidth) return trimmed;
  const scale = options.maxWidth / trimmed.width;
  return resizeRaster(trimmed, options.maxWidth, Math.max(1, trimmed.height * scale));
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
