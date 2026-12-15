import sharp from 'sharp';
import {
  cropCentre,
  frameBytes,
  loopCycles,
  mapBytes,
  mapPagePixels,
  mapPages,
  motionFrames,
  motionLoop,
  seededRandom,
  transparent,
} from './effect-kit.js';
import { ImagingError, messages } from './errors.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  keptPage,
  pageOf,
  pickPages,
  samplePlan,
} from './frames.js';
import { forRowSlices, rawInput, renderPages, yieldToLoop } from './raster.js';

// The effect implementations behind `effect-registry.ts`: each takes frames (and the abort signal
// where it processes page by page) and returns new frames.

/** The fastest delay GIF players honour; shorter ones are played at 100 ms. */
const minDelayMs = 20;
/** `slow` never stretches a frame past this (unless it already was longer). */
const maxSlowDelayMs = 1000;

/** A still image becomes this many frames of `delay` ms for the moving effects. */
const motion = {
  spin: { frames: 20, delay: 60, msPerTurn: 1200 },
  shake: { frames: 12, delay: 40 },
} as const;

export function deepfry(frames: Frames, signal?: AbortSignal): Promise<Frames> {
  return mapPages(frames, signal, deepfryPage);
}

export function jpeg(frames: Frames, signal?: AbortSignal): Promise<Frames> {
  return mapPages(frames, signal, jpegPage);
}

export function invert(frames: Frames, signal?: AbortSignal): Promise<Frames> {
  return mapBytes(
    frames,
    (src, dst, i) => {
      dst[i] = 255 - (src[i] ?? 0);
      dst[i + 1] = 255 - (src[i + 1] ?? 0);
      dst[i + 2] = 255 - (src[i + 2] ?? 0);
    },
    signal,
  );
}

export function greyscale(frames: Frames, signal?: AbortSignal): Promise<Frames> {
  return mapBytes(
    frames,
    (src, dst, i) => {
      const y = Math.round(
        0.299 * (src[i] ?? 0) + 0.587 * (src[i + 1] ?? 0) + 0.114 * (src[i + 2] ?? 0),
      );
      dst[i] = y;
      dst[i + 1] = y;
      dst[i + 2] = y;
    },
    signal,
  );
}

/**
 * A Gaussian blur whose radius follows the width, so it looks the same at every output size:
 * `strength` 4 (the default) is a sigma of an 80th of the width, at least 2 px.
 */
export function blur(frames: Frames, strength: number, signal?: AbortSignal): Promise<Frames> {
  return mapPages(frames, signal, (page, width, height) =>
    sharp(page, rawInput(width, height))
      .blur(Math.max(strength / 2, (width * strength) / 320))
      .raw()
      .toBuffer(),
  );
}

export function slow(frames: Frames): Frames {
  return {
    ...frames,
    delay: frames.delay.map((d) => Math.max(d, Math.min(maxSlowDelayMs, d * 2))),
  };
}

export function freeze(frames: Frames): Frames {
  // Loop count 1 writes no loop extension: players show the animation once.
  return { ...frames, delay: [...frames.delay], loop: 1 };
}

/** Puts a page's own alpha back on the RGB of a JPEG round trip. */
async function jpegRoundTrip(page: Buffer, jpeg: Buffer, width: number, height: number) {
  const rgb = await sharp(jpeg).removeAlpha().raw().toBuffer();
  if (rgb.length !== width * height * 3) throw new Error('unexpected JPEG size');
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < out.length; i += 4, j += 3) {
    out[i] = rgb[j] ?? 0;
    out[i + 1] = rgb[j + 1] ?? 0;
    out[i + 2] = rgb[j + 2] ?? 0;
    out[i + 3] = page[i + 3] ?? 0;
  }
  return out;
}

async function deepfryPage(page: Buffer, width: number, height: number): Promise<Buffer> {
  const jpeg = await sharp(page, rawInput(width, height))
    .removeAlpha()
    .modulate({ saturation: 3, brightness: 1.1 })
    .linear(1.7, -70)
    // A 3x3 sharpening kernel: `sharpen()` works in LAB and costs ten times as much per frame.
    .convolve({ width: 3, height: 3, kernel: [0, -1, 0, -1, 5, -1, 0, -1, 0] })
    .jpeg({ quality: 10 })
    .toBuffer();
  return jpegRoundTrip(page, jpeg, width, height);
}

async function jpegPage(page: Buffer, width: number, height: number): Promise<Buffer> {
  const jpeg = await sharp(page, rawInput(width, height))
    .removeAlpha()
    .jpeg({ quality: 4 })
    .toBuffer();
  return jpegRoundTrip(page, jpeg, width, height);
}

/** haah (`keepLeft`): the left half mirrored onto the right; waaw: the right half onto the left. */
export async function mirrorColumns(
  frames: Frames,
  keepLeft: boolean,
  signal?: AbortSignal,
): Promise<Frames> {
  // A fresh allocation starts at offset 0 of its own memory, so it can be read as whole pixels.
  const data = Buffer.alloc(frames.data.length);
  frames.data.copy(data);
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  const { width } = frames;
  const rows = frames.pageHeight * frames.pages;
  const half = Math.floor(width / 2);
  for (let y = 0; y < rows; y++) {
    if (y % frames.pageHeight === 0) {
      await yieldToLoop();
      signal?.throwIfAborted();
    }
    const row = y * width;
    for (let x = 0; x < half; x++) {
      const left = row + x;
      const right = row + width - 1 - x;
      if (keepLeft) pixels[right] = pixels[left] ?? 0;
      else pixels[left] = pixels[right] ?? 0;
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/**
 * woow (`keepTop`): the top half mirrored onto the bottom; hooh: the bottom half onto the top. Row
 * copies, a page at a time with a turn of the event loop before each.
 */
export async function mirrorRows(
  frames: Frames,
  keepTop: boolean,
  signal?: AbortSignal,
): Promise<Frames> {
  const data = Buffer.from(frames.data);
  const rowBytes = frames.width * 4;
  const h = frames.pageHeight;
  for (let page = 0; page < frames.pages; page++) {
    await yieldToLoop();
    signal?.throwIfAborted();
    const base = page * frameBytes(frames);
    for (let y = 0; y < Math.floor(h / 2); y++) {
      const top = base + y * rowBytes;
      const bottom = base + (h - 1 - y) * rowBytes;
      if (keepTop) data.copy(data, bottom, top, top + rowBytes);
      else data.copy(data, top, bottom, bottom + rowBytes);
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/**
 * `blocks` blocks across (each at least 2 px; the default 32 is a 32nd of the width), each filled
 * with its average colour. The event loop gets a turn between slices of whole blocks.
 */
export function pixelate(frames: Frames, blocks: number, signal?: AbortSignal): Promise<Frames> {
  const { width } = frames;
  const block = Math.max(2, Math.round(width / blocks));
  // Slices of whole blocks of rows, so each block is averaged at once.
  return mapPagePixels(
    frames,
    signal,
    (src, data, _index, start, end) => {
      for (let by = start; by < end; by += block) {
        const yEnd = Math.min(end, by + block);
        for (let bx = 0; bx < width; bx += block) {
          const xEnd = Math.min(width, bx + block);
          const sum = [0, 0, 0, 0];
          for (let y = by; y < yEnd; y++) {
            for (let x = bx; x < xEnd; x++) {
              const i = (y * width + x) * 4;
              for (let c = 0; c < 4; c++) sum[c] = (sum[c] ?? 0) + (src[i + c] ?? 0);
            }
          }
          const n = (yEnd - by) * (xEnd - bx);
          const avg = sum.map((s) => Math.round(s / n));
          for (let y = by; y < yEnd; y++) {
            for (let x = bx; x < xEnd; x++) {
              const i = (y * width + x) * 4;
              for (let c = 0; c < 4; c++) data[i + c] = avg[c] ?? 0;
            }
          }
        }
      }
    },
    block,
  );
}

/** The centred square of each frame inside a circle; outside it is transparent. */
export async function circle(frames: Frames, signal?: AbortSignal): Promise<Frames> {
  const side = Math.min(frames.width, frames.pageHeight);
  const left = Math.floor((frames.width - side) / 2);
  const top = Math.floor((frames.pageHeight - side) / 2);
  const radius = side / 2;
  const mask = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const d = Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
      mask[y * side + x] = Math.round(Math.min(1, Math.max(0, radius - d)) * 255);
    }
  }
  const out = { width: side, pageHeight: side };
  const data = Buffer.alloc(frameBytes(out) * frames.pages);
  const src = frames.data;
  for (let page = 0; page < frames.pages; page++) {
    const srcBase = page * frameBytes(frames);
    const dstBase = page * frameBytes(out);
    await forRowSlices(
      side,
      side,
      (start, end) => {
        for (let y = start; y < end; y++) {
          for (let x = 0; x < side; x++) {
            const m = mask[y * side + x] ?? 0;
            if (m === 0) continue;
            const s = srcBase + ((y + top) * frames.width + x + left) * 4;
            const d = dstBase + (y * side + x) * 4;
            data[d] = src[s] ?? 0;
            data[d + 1] = src[s + 1] ?? 0;
            data[d + 2] = src[s + 2] ?? 0;
            data[d + 3] = Math.round(((src[s + 3] ?? 0) * m) / 255);
          }
        }
      },
      { signal },
    );
  }
  return { ...frames, ...out, data, delay: [...frames.delay] };
}

/**
 * Rotates about the centre in whole turns over the loop (about one per 1.2 s, at most one per 6
 * frames so a slow GIF does not alias), canvas kept.
 */
export async function spin(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  const { source, delay } = motionFrames(frames, motion.spin, budget);
  const total = delay.reduce((sum, d) => sum + d, 0);
  const turns = loopCycles(total, motion.spin.msPerTurn, source.length);
  const { width, pageHeight } = frames;
  const data = await renderPages(frames, source.length, signal, async (index) => {
    const angle = ((360 * turns * index) / source.length) % 360;
    const page = pageOf(frames, source[index] ?? 0);
    if (angle === 0) return Buffer.from(page);
    const { data: rotated, info } = await sharp(page, rawInput(width, pageHeight))
      .rotate(angle, { background: transparent })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return cropCentre({ data: rotated, width: info.width, height: info.height }, width, pageHeight);
  });
  return { ...frames, data, pages: source.length, delay, loop: motionLoop(frames) };
}

/** Shifts each frame by a small pseudo-random offset; the uncovered edge is transparent. */
export async function shake(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  const { source, delay } = motionFrames(frames, motion.shake, budget);
  const { width, pageHeight } = frames;
  const amplitude = Math.max(2, Math.round(Math.min(width, pageHeight) * 0.04));
  const random = seededRandom(0x5eed);
  const offsets = source.map(() => ({
    dx: Math.round((random() * 2 - 1) * amplitude),
    dy: Math.round((random() * 2 - 1) * amplitude),
  }));
  const rowBytes = width * 4;
  const data = await renderPages(frames, source.length, signal, async (index) => {
    const page = pageOf(frames, source[index] ?? 0);
    const { dx = 0, dy = 0 } = offsets[index] ?? {};
    const out = Buffer.alloc(rowBytes * pageHeight);
    const x0 = Math.max(0, dx);
    const x1 = Math.min(width, width + dx);
    for (let y = 0; y < pageHeight; y++) {
      const sy = y - dy;
      if (sy < 0 || sy >= pageHeight || x1 <= x0) continue;
      page.copy(
        out,
        y * rowBytes + x0 * 4,
        sy * rowBytes + (x0 - dx) * 4,
        sy * rowBytes + (x1 - dx) * 4,
      );
    }
    return out;
  });
  return { ...frames, data, pages: source.length, delay, loop: motionLoop(frames) };
}

/**
 * Plays the animation backwards: the frames the budget keeps, sampled evenly along the reversed
 * timeline (one that stops still ends on its first frame), copied once.
 */
export function reverse(frames: Frames, budget: FrameBudget = fullBudget): Frames {
  const backwards = {
    pages: frames.pages,
    delay: [...frames.delay].reverse(),
    loop: frames.loop,
  };
  const kept = samplePlan(backwards, budgetFrames(frames.width * frames.pageHeight, budget));
  return pickPages(
    frames,
    kept.source.map((i) => frames.pages - 1 - i),
    kept.delay,
  );
}

/**
 * Halves each delay in whole centiseconds (GIF's unit), never below `minDelayMs`. When every frame
 * is already that fast, every other frame is dropped instead (an animation of 2 frames is kept), and
 * one that stops still ends on its last frame (`keptPage`).
 */
export function speed(frames: Frames): Frames {
  if (frames.delay.every((d) => d <= minDelayMs)) {
    if (frames.pages <= 2) return { ...frames, delay: [...frames.delay] };
    const pages = Math.ceil(frames.pages / 2);
    const source = Array.from({ length: pages }, (_, page) => keptPage(frames, page * 2, 2));
    return pickPages(
      frames,
      source,
      source.map((_, page) => frames.delay[page * 2] ?? minDelayMs),
    );
  }
  return {
    ...frames,
    delay: frames.delay.map((d) => Math.max(minDelayMs, Math.round(d / 20) * 10)),
  };
}

/** A pixel that reads as caption-bar white: light in every channel and mostly opaque. */
function nearWhite(data: Buffer, i: number): boolean {
  return (
    (data[i + 3] ?? 0) >= 200 &&
    (data[i] ?? 0) >= 225 &&
    (data[i + 1] ?? 0) >= 225 &&
    (data[i + 2] ?? 0) >= 225
  );
}

/**
 * Finds a caption bar on the first frame: it starts with a fully white row at the very top, and
 * every row in it is white at both edges and at least a fifth white (the caption's text sits in
 * the middle, and a bold line of it can cover most of a row).
 * The bar ends at its last fully white row (the padding under the text). Returns the rows to cut,
 * or 0 when there is no bar of at least 5% of the height that leaves a fifth of the image below.
 */
export function captionBarHeight(frames: Frames): number {
  const { width, pageHeight, data } = frames;
  const margin = Math.max(2, Math.round(width / 50));
  const slack = Math.max(1, Math.floor(width / 200));
  const whiteIn = (y: number, from: number, to: number) => {
    let count = 0;
    for (let x = from; x < to; x++) if (nearWhite(data, (y * width + x) * 4)) count++;
    return count;
  };
  const fullyWhite = (y: number) => whiteIn(y, 0, width) >= width - slack;
  const barLike = (y: number) =>
    whiteIn(y, 0, margin) === margin &&
    whiteIn(y, width - margin, width) === margin &&
    whiteIn(y, 0, width) >= width / 5;

  if (!fullyWhite(0)) return 0;
  let lastWhite = 0;
  for (let y = 0; y < pageHeight && barLike(y); y++) {
    if (fullyWhite(y)) lastWhite = y;
  }
  const cut = lastWhite + 1;
  if (cut < pageHeight * 0.05 || pageHeight - cut < Math.max(16, pageHeight * 0.2)) return 0;
  return cut;
}

export function uncaption(frames: Frames): Frames {
  const cut = captionBarHeight(frames);
  if (cut === 0) throw new ImagingError(messages.noCaptionBar);
  const pageHeight = frames.pageHeight - cut;
  const rowBytes = frames.width * 4;
  const bytes = rowBytes * pageHeight;
  const data = Buffer.alloc(bytes * frames.pages);
  for (let page = 0; page < frames.pages; page++) {
    const start = page * frameBytes(frames) + cut * rowBytes;
    frames.data.copy(data, page * bytes, start, start + bytes);
  }
  return { ...frames, data, pageHeight, delay: [...frames.delay] };
}
