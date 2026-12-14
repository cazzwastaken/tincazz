import sharp from 'sharp';
import { limits } from './config.js';
import { transparent } from './effect-kit.js';
import { type Frames, pageOf } from './frames.js';
import { rawInput, renderPages } from './raster.js';

// Effects that change an image's shape or layout: flips, turns, stretching and tiling. Each output
// frame is at most as wide as its source and the strip stays within the decode limits, so the size
// ladder's width predictions still hold.

/** Each frame mirrored left to right. */
export function hflip(frames: Frames): Frames {
  const data = Buffer.alloc(frames.data.length);
  frames.data.copy(data);
  // A fresh allocation starts at offset 0 of its own memory, so it can be read as whole pixels.
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  const { width } = frames;
  const rows = frames.pageHeight * frames.pages;
  for (let y = 0; y < rows; y++) pixels.subarray(y * width, (y + 1) * width).reverse();
  return { ...frames, data, delay: [...frames.delay] };
}

/** Each frame upside down. */
export function vflip(frames: Frames): Frames {
  const data = Buffer.alloc(frames.data.length);
  const rowBytes = frames.width * 4;
  const h = frames.pageHeight;
  for (let page = 0; page < frames.pages; page++) {
    const base = page * rowBytes * h;
    for (let y = 0; y < h; y++) {
      const from = base + (h - 1 - y) * rowBytes;
      frames.data.copy(data, base + y * rowBytes, from, from + rowBytes);
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/**
 * The size of a frame of `width` x `height` turned by `degrees` (clockwise) with its corners kept:
 * the turned bounding box, shrunk when needed to be no wider than `width`, no taller than
 * `limits.maxPageHeight` and to hold at most `maxPixels` (so a portrait frame turned on its side
 * shrinks).
 */
export function rotatedSize(
  width: number,
  height: number,
  degrees: number,
  maxPixels: number = width * height,
): { width: number; height: number } {
  const radians = (degrees * Math.PI) / 180;
  // Snap the rounding noise of whole quarter turns (cos 90° is 6e-17).
  const cos = Math.abs(Math.cos(radians)) < 1e-9 ? 0 : Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians)) < 1e-9 ? 0 : Math.abs(Math.sin(radians));
  const boxWidth = width * cos + height * sin;
  const boxHeight = width * sin + height * cos;
  const scale = Math.min(
    1,
    width / boxWidth,
    Math.max(height, limits.maxPageHeight) / boxHeight,
    Math.sqrt(Math.max(width * height, maxPixels) / (boxWidth * boxHeight)),
  );
  return {
    width: Math.max(1, Math.round(boxWidth * scale)),
    height: Math.max(1, Math.round(boxHeight * scale)),
  };
}

/** Each frame turned `degrees` clockwise; the corners stay in view on a transparent canvas. */
export async function rotate(
  frames: Frames,
  degrees: number,
  signal: AbortSignal | undefined,
): Promise<Frames> {
  const turn = ((degrees % 360) + 360) % 360;
  if (turn === 0) return { ...frames, data: Buffer.from(frames.data), delay: [...frames.delay] };
  const { width, pageHeight } = frames;
  // The turned canvas may grow up to the strip's pixel limit (a still turned 45° keeps its size).
  const maxPixels = Math.floor(limits.maxStripPixels / frames.pages);
  const out = rotatedSize(width, pageHeight, turn, maxPixels);
  const data = await renderPages(
    { width: out.width, pageHeight: out.height },
    frames.pages,
    signal,
    async (index) => {
      const { data: turned, info } = await sharp(pageOf(frames, index), rawInput(width, pageHeight))
        .rotate(turn, { background: transparent })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      if (info.width === out.width && info.height === out.height) return turned;
      return sharp(turned, rawInput(info.width, info.height))
        .resize(out.width, out.height, { fit: 'fill' })
        .raw()
        .toBuffer();
    },
  );
  return { ...frames, data, width: out.width, pageHeight: out.height, delay: [...frames.delay] };
}

/** Each frame resized to `width` x `height`, aspect ratio ignored. */
async function resizeFrames(
  frames: Frames,
  width: number,
  height: number,
  signal: AbortSignal | undefined,
): Promise<Frames> {
  const data = await renderPages({ width, pageHeight: height }, frames.pages, signal, (index) =>
    sharp(pageOf(frames, index), rawInput(frames.width, frames.pageHeight))
      .resize(width, height, { fit: 'fill' })
      .raw()
      .toBuffer(),
  );
  return { ...frames, data, width, pageHeight: height, delay: [...frames.delay] };
}

/** Squashed to half its height, so it looks twice as wide. */
export function stretch(frames: Frames, signal: AbortSignal | undefined): Promise<Frames> {
  return resizeFrames(frames, frames.width, Math.max(1, Math.round(frames.pageHeight / 2)), signal);
}

/** Squeezed to half its width, so it looks twice as tall. */
export function squish(frames: Frames, signal: AbortSignal | undefined): Promise<Frames> {
  return resizeFrames(frames, Math.max(1, Math.round(frames.width / 2)), frames.pageHeight, signal);
}

/**
 * A `count` x `count` grid of the frame shrunk to fit one cell. Cells are whole pixels, so the
 * output can be a few pixels smaller than the source (at least one pixel per cell).
 */
export async function tile(
  frames: Frames,
  count: number,
  signal: AbortSignal | undefined,
): Promise<Frames> {
  const cellWidth = Math.max(1, Math.floor(frames.width / count));
  const cellHeight = Math.max(1, Math.floor(frames.pageHeight / count));
  const width = cellWidth * count;
  const pageHeight = cellHeight * count;
  const rowBytes = width * 4;
  const cellRowBytes = cellWidth * 4;
  const data = await renderPages({ width, pageHeight }, frames.pages, signal, async (index) => {
    const cell = await sharp(pageOf(frames, index), rawInput(frames.width, frames.pageHeight))
      .resize(cellWidth, cellHeight, { fit: 'fill' })
      .raw()
      .toBuffer();
    const out = Buffer.alloc(rowBytes * pageHeight);
    // One row of cells, then that band copied down the grid.
    for (let y = 0; y < cellHeight; y++) {
      const from = y * cellRowBytes;
      for (let column = 0; column < count; column++) {
        cell.copy(out, y * rowBytes + column * cellRowBytes, from, from + cellRowBytes);
      }
    }
    const band = rowBytes * cellHeight;
    for (let row = 1; row < count; row++) out.copy(out, row * band, 0, band);
    return out;
  });
  return { ...frames, data, width, pageHeight, delay: [...frames.delay] };
}
