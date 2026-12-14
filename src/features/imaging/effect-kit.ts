import { limits } from './config.js';
import { type Frames, pageOf } from './frames.js';
import { renderPages, yieldToLoop } from './raster.js';

// Shared helpers for effect implementations. This module imports nothing from the effects or their
// registry, so any effect file (`effects.ts`, `tint.ts`, a future `warp.ts`) can use it.

export const frameBytes = (frames: Pick<Frames, 'width' | 'pageHeight'>) =>
  frames.width * frames.pageHeight * 4;

/** A transparent background for sharp operations that grow or move a frame. */
export const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

/** Runs `run` on each page (same size in and out), keeping timing. `signal` is checked between pages. */
export async function mapPages(
  frames: Frames,
  signal: AbortSignal | undefined,
  run: (page: Buffer, width: number, height: number) => Promise<Buffer>,
): Promise<Frames> {
  const data = await renderPages(frames, frames.pages, signal, (index) =>
    run(pageOf(frames, index), frames.width, frames.pageHeight),
  );
  return { ...frames, data, delay: [...frames.delay] };
}

/**
 * Per-pixel colour change; alpha is kept. `i` is the pixel's byte offset in the whole strip. The
 * event loop gets a turn before each page: a whole strip is tens of millions of pixels.
 */
export async function mapBytes(
  frames: Frames,
  map: (src: Buffer, dst: Buffer, i: number) => void,
): Promise<Frames> {
  const data = Buffer.alloc(frames.data.length);
  const src = frames.data;
  const bytes = frameBytes(frames);
  for (let start = 0; start < src.length; start += bytes) {
    await yieldToLoop();
    // Writes the channels in place: no per-pixel allocation.
    for (let i = start; i < start + bytes; i += 4) {
      map(src, data, i);
      data[i + 3] = src[i + 3] ?? 0;
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/**
 * Output frames of a moving effect: a still image becomes `still.frames` frames of `still.delay`
 * ms; an animation of fewer than that many frames is repeated until it has at least as many (as
 * far as the frame and pixel limits allow), so the motion stays smooth. Returns the source page
 * and delay of each output frame.
 */
export function motionFrames(
  frames: Pick<Frames, 'width' | 'pageHeight' | 'pages' | 'delay'>,
  still: { frames: number; delay: number },
): { source: number[]; delay: number[] } {
  if (frames.pages === 1) {
    return {
      source: Array.from({ length: still.frames }, () => 0),
      delay: Array.from({ length: still.frames }, () => still.delay),
    };
  }
  const cap = Math.min(
    limits.maxFrames,
    Math.floor(limits.maxStripPixels / (frames.width * frames.pageHeight)),
  );
  const repeats = Math.max(
    1,
    Math.min(Math.ceil(still.frames / frames.pages), Math.floor(cap / frames.pages)),
  );
  const source: number[] = [];
  for (let r = 0; r < repeats; r++) for (let p = 0; p < frames.pages; p++) source.push(p);
  return { source, delay: source.map((p) => frames.delay[p] ?? 0) };
}

/**
 * The loop count of a moving effect's output: a still source (whose GIF may say "play once") now
 * moves, so it loops forever; an animation keeps its own count.
 */
export function motionLoop(frames: Pick<Frames, 'pages' | 'loop'>): number {
  return frames.pages === 1 ? 0 : frames.loop;
}

/**
 * `raster` centred in a transparent `width` x `height` canvas: cropped on an axis where it is
 * larger, padded where it is smaller (a wide image turned 90° is narrower than its canvas).
 */
export function cropCentre(
  raster: { data: Buffer; width: number; height: number },
  width: number,
  height: number,
): Buffer {
  const left = Math.max(0, Math.floor((raster.width - width) / 2));
  const top = Math.max(0, Math.floor((raster.height - height) / 2));
  const padX = Math.max(0, Math.floor((width - raster.width) / 2));
  const padY = Math.max(0, Math.floor((height - raster.height) / 2));
  const out = Buffer.alloc(width * height * 4);
  const copyWidth = Math.min(width, raster.width - left);
  const rows = Math.min(height, raster.height - top);
  for (let y = 0; y < rows; y++) {
    const s = ((y + top) * raster.width + left) * 4;
    raster.data.copy(out, ((y + padY) * width + padX) * 4, s, s + copyWidth * 4);
  }
  return out;
}

/** A small seeded generator (mulberry32), so a random-looking effect is the same every time. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
