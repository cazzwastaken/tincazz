import sharp from 'sharp';
import { limits } from './config.js';
import { cropCentre, transparent } from './effect-kit.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  pageOf,
  sampleFrames,
} from './frames.js';
import { rawInput, renderPages, takeTurn } from './raster.js';

// Effects that change an image's shape or layout: flips, turns, stretching and tiling. Each output
// frame is at most as wide as the size ladder's rung (only `rotate` grows past its source's width,
// in proportion to the rung) and the strip stays within the decode limits, so the ladder's width
// predictions still hold.

/** Each frame mirrored left to right, a page between turns of the event loop. */
export async function hflip(frames: Frames, signal?: AbortSignal): Promise<Frames> {
  const data = Buffer.alloc(frames.data.length);
  frames.data.copy(data);
  // A fresh allocation starts at offset 0 of its own memory, so it can be read as whole pixels.
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  const { width, pageHeight } = frames;
  for (let page = 0; page < frames.pages; page++) {
    await takeTurn();
    signal?.throwIfAborted();
    const end = (page + 1) * pageHeight;
    for (let y = page * pageHeight; y < end; y++) {
      pixels.subarray(y * width, (y + 1) * width).reverse();
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/** Each frame upside down, a page between turns of the event loop. */
export async function vflip(frames: Frames, signal?: AbortSignal): Promise<Frames> {
  const data = Buffer.alloc(frames.data.length);
  const rowBytes = frames.width * 4;
  const h = frames.pageHeight;
  for (let page = 0; page < frames.pages; page++) {
    await takeTurn();
    signal?.throwIfAborted();
    const base = page * rowBytes * h;
    for (let y = 0; y < h; y++) {
      const from = base + (h - 1 - y) * rowBytes;
      frames.data.copy(data, base + y * rowBytes, from, from + rowBytes);
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/** The bounding box of a `width` x `height` frame turned by `degrees`, before any shrinking. */
function turnedBox(width: number, height: number, degrees: number) {
  const radians = (degrees * Math.PI) / 180;
  // Snap the rounding noise of whole quarter turns (cos 90° is 6e-17).
  const cos = Math.abs(Math.cos(radians)) < 1e-9 ? 0 : Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians)) < 1e-9 ? 0 : Math.abs(Math.sin(radians));
  return { width: width * cos + height * sin, height: width * sin + height * cos };
}

/**
 * The size of a frame of `width` x `height` turned by `degrees` (clockwise) with its corners kept:
 * the turned bounding box, shrunk when needed to be no wider than `maxWidth` (the size ladder's
 * rung, so a portrait turned on its side fills the rung instead of keeping its own narrow width),
 * no taller than `limits.maxPageHeight` and to hold at most `maxPixels` (never less than the
 * source's own pixels).
 */
export function rotatedSize(
  width: number,
  height: number,
  degrees: number,
  maxWidth: number = width,
  maxPixels: number = width * height,
): { width: number; height: number } {
  const box = turnedBox(width, height, degrees);
  const scale = Math.min(
    1,
    maxWidth / box.width,
    Math.max(height, limits.maxPageHeight) / box.height,
    Math.sqrt(Math.max(width * height, maxPixels) / (box.width * box.height)),
  );
  return {
    width: Math.max(1, Math.round(box.width * scale)),
    height: Math.max(1, Math.round(box.height * scale)),
  };
}

const wholeTurn = (degrees: number) => ((degrees % 360) + 360) % 360;

/**
 * The pixels of a `width` x `height` page turned by `degrees` (`rotate`'s output page) when its
 * frames fit the encode budget: then the strip limit never shrinks it (budgeted frames hold 8
 * million pixels, the strip 52), so the size ladder learns the frames that fit before decoding.
 */
export function rotatedPagePixels(
  width: number,
  height: number,
  degrees: number,
  maxWidth: number,
): number {
  if (wholeTurn(degrees) === 0) return width * height;
  const out = rotatedSize(width, height, wholeTurn(degrees), maxWidth, Number.POSITIVE_INFINITY);
  return out.width * out.height;
}

/**
 * Each frame turned `degrees` clockwise; the corners stay in view on a transparent canvas, at most
 * `maxWidth` wide. A quarter turn is exact (then resized once if it must shrink); any other angle
 * is turned and scaled in one resample, unless it shrinks below half size. Only the frames that fit
 * `budget` at the turned size are turned (sampled evenly first; the size ladder's decode already
 * keeps only those, through `rotatedPagePixels`).
 */
export async function rotate(
  source: Frames,
  degrees: number,
  maxWidth: number,
  signal: AbortSignal | undefined,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  const turn = wholeTurn(degrees);
  if (turn === 0) return { ...source, data: Buffer.from(source.data), delay: [...source.delay] };
  const { width, pageHeight } = source;
  const frames = sampleFrames(
    source,
    budgetFrames(rotatedPagePixels(width, pageHeight, turn, maxWidth), budget),
  );
  // The turned canvas may grow up to the strip's pixel limit (a still turned 45° keeps its size).
  const maxPixels = Math.floor(limits.maxStripPixels / frames.pages);
  const out = rotatedSize(width, pageHeight, turn, maxWidth, maxPixels);
  const box = turnedBox(width, pageHeight, turn);
  const scale = Math.min(out.width / box.width, out.height / box.height);
  // Down to half size the turn scales in the same resample. Smaller (a tall strip turned almost on
  // its side) the affine's interpolation alone aliases, so the page is shrunk first with a
  // filtered resize and then only turned.
  const shrinkFirst = scale < 0.5;
  const shrunk = {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(pageHeight * scale)),
  };
  const radians = (turn * Math.PI) / 180;
  const cos = Math.cos(radians) * (shrinkFirst ? 1 : scale);
  const sin = Math.sin(radians) * (shrinkFirst ? 1 : scale);
  const data = await renderPages(
    { width: out.width, pageHeight: out.height },
    frames.pages,
    signal,
    async (index) => {
      const page = sharp(pageOf(frames, index), rawInput(width, pageHeight));
      if (turn % 90 === 0) {
        const turned = await page.rotate(turn).raw().toBuffer({ resolveWithObject: true });
        if (turned.info.width === out.width && turned.info.height === out.height) {
          return turned.data;
        }
        return sharp(turned.data, rawInput(turned.info.width, turned.info.height))
          .resize(out.width, out.height, { fit: 'fill' })
          .raw()
          .toBuffer();
      }
      // Clockwise in image coordinates (y down); the box it lands in can be a pixel off the
      // rounded size, so it is centred on the exact canvas without resampling.
      const source = shrinkFirst
        ? sharp(
            await page.resize(shrunk.width, shrunk.height, { fit: 'fill' }).raw().toBuffer(),
            rawInput(shrunk.width, shrunk.height),
          )
        : page;
      const turned = await source
        .affine(
          [
            [cos, -sin],
            [sin, cos],
          ],
          { background: transparent },
        )
        .raw()
        .toBuffer({ resolveWithObject: true });
      return cropCentre(
        { data: turned.data, width: turned.info.width, height: turned.info.height },
        out.width,
        out.height,
      );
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
