import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  pageOf,
  samplePlan,
} from './frames.js';
import { forRowSlices, renderPages, takeTurn } from './raster.js';

// Shared helpers for effect implementations. This module imports nothing from the effects or their
// registry, so any effect file (`effects.ts`, `tint.ts`, the warp engine in `warp.ts`) can use it.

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
 * event loop gets a turn (and `signal` a check) before each page and every `slicePixels` of a
 * page: a whole strip is tens of millions of pixels.
 */
export async function mapBytes(
  frames: Frames,
  map: (src: Buffer, dst: Buffer, i: number) => void,
  signal?: AbortSignal,
): Promise<Frames> {
  const data = Buffer.alloc(frames.data.length);
  const src = frames.data;
  const bytes = frameBytes(frames);
  for (let page = 0; page < src.length; page += bytes) {
    await forRowSlices(
      frames.width,
      frames.pageHeight,
      (start, end) => {
        // Writes the channels in place: no per-pixel allocation.
        const last = page + end * frames.width * 4;
        for (let i = page + start * frames.width * 4; i < last; i += 4) {
          map(src, data, i);
          data[i + 3] = src[i + 3] ?? 0;
        }
      },
      { signal },
    );
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/**
 * Per-pixel JavaScript, one page at a time and a slice of its rows at a time (`forRowSlices`):
 * `run` fills the rows `start` to `end` of `dst` (zeroed, the page's size) from the page `src`, with
 * the page's index; `align` keeps whole blocks of rows together. The event loop gets a turn and
 * `signal` a check between slices, so the work cannot stall the bot even on a tall page.
 */
export async function mapPagePixels(
  frames: Frames,
  signal: AbortSignal | undefined,
  run: (src: Buffer, dst: Buffer, index: number, start: number, end: number) => void,
  align = 1,
): Promise<Frames> {
  const bytes = frameBytes(frames);
  const data = Buffer.alloc(bytes * frames.pages);
  for (let index = 0; index < frames.pages; index++) {
    const src = pageOf(frames, index);
    const dst = data.subarray(index * bytes, (index + 1) * bytes);
    await forRowSlices(
      frames.width,
      frames.pageHeight,
      (start, end) => run(src, dst, index, start, end),
      { signal, align },
    );
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/** Copies each pixel's alpha from `src` onto `dst` (same size): sharp filters also change it. */
export function copyAlpha(src: Buffer, dst: Buffer): Buffer {
  for (let i = 3; i < dst.length; i += 4) dst[i] = src[i] ?? 0;
  return dst;
}

/**
 * `count` delays in whole centiseconds (all a GIF stores) adding up to `total` ms, as even as they
 * can be.
 */
export function spreadDelay(total: number, count: number): number[] {
  const ticks = Math.round(total / 10);
  return Array.from(
    { length: count },
    (_, i) => 10 * (Math.round(((i + 1) * ticks) / count) - Math.round((i * ticks) / count)),
  );
}

/**
 * How many frames a still of this size can move in, up to `wanted`: as many as the encode budget
 * allows (`budgetFrames`), at least one, so the encode never drops a frame that was drawn and a
 * narrower ladder rung never draws more than the first.
 */
export function stillFrameCount(
  frames: Pick<Frames, 'width' | 'pageHeight'>,
  wanted: number,
  budget: FrameBudget = fullBudget,
): number {
  return Math.min(wanted, budgetFrames(frames.width * frames.pageHeight, budget));
}

/**
 * Output frames of a moving effect, all within the encode budget (`budgetFrames`), so the encode
 * keeps every frame drawn. A still image becomes `still.frames` frames of `still.delay` ms, or fewer
 * and longer ones over the same loop when more would not fit: rainbow keeps all 24 up to 512 x 651,
 * and the tallest page (512 x 2048) gets 7. An animation with more frames than fit is sampled down
 * evenly first (`samplePlan`: each frame lasts its group, so it plays as long); one of fewer than
 * `still.frames` frames is played over again until it has at least as many, as far as the budget
 * allows, so the motion stays smooth and every source frame is still shown. Returns the source page
 * and delay of each output frame.
 */
export function motionFrames(
  frames: Pick<Frames, 'width' | 'pageHeight' | 'pages' | 'delay'> & Partial<Pick<Frames, 'loop'>>,
  still: { frames: number; delay: number },
  budget: FrameBudget = fullBudget,
): { source: number[]; delay: number[] } {
  if (frames.pages === 1) {
    const count = stillFrameCount(frames, still.frames, budget);
    return {
      source: Array.from({ length: count }, () => 0),
      delay:
        count === still.frames
          ? Array.from({ length: count }, () => still.delay)
          : spreadDelay(still.frames * still.delay, count),
    };
  }
  const fit = budgetFrames(frames.width * frames.pageHeight, budget);
  if (frames.pages > fit) return samplePlan({ ...frames, loop: frames.loop ?? 0 }, fit);
  const repeats = Math.max(
    1,
    Math.min(Math.ceil(still.frames / frames.pages), Math.floor(fit / frames.pages)),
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

/** What `animate` passes to draw one output frame. */
export interface MotionFrame {
  /** the source page shown in this frame (raw RGBA, the source's size; do not write to it) */
  page: Buffer;
  /** this frame's index, from 0 */
  index: number;
  /** how many frames the output has */
  count: number;
  /** when this frame starts, in ms from the start of the output */
  start: number;
  /** total play time of the output, in ms */
  total: number;
}

/**
 * A moving effect: the output frames of `motionFrames(frames, still)`, each drawn by `draw` at the
 * source's size, looping as `motionLoop` says. The event loop gets a turn before each frame and
 * `signal` is checked between frames. Anything random must be drawn before calling this, since
 * frames are drawn several at a time.
 */
export async function animate(
  frames: Frames,
  still: { frames: number; delay: number },
  signal: AbortSignal | undefined,
  draw: (frame: MotionFrame) => Buffer | Promise<Buffer>,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  const { source, delay } = motionFrames(frames, still, budget);
  const starts: number[] = [];
  let total = 0;
  for (const d of delay) {
    starts.push(total);
    total += d;
  }
  // Turns are taken in order (`takeTurn`), so each frame's JavaScript gets its own pass of the event
  // loop even though `renderPages` starts several at once (sharp work in a frame still overlaps).
  const data = await renderPages(frames, source.length, signal, async (index) => {
    await takeTurn();
    signal?.throwIfAborted();
    const page = pageOf(frames, source[index] ?? 0);
    return draw({ page, index, count: source.length, start: starts[index] ?? 0, total });
  });
  return { ...frames, data, pages: source.length, delay, loop: motionLoop(frames) };
}

/**
 * Whole cycles of a looping motion over `total` ms of `frames` output frames: about one per
 * `msPerCycle` (one for a still's loop), at least one, and at most one per 6 frames. Without that
 * cap a slow animation (a slideshow of 2 s frames) would get dozens of cycles over a handful of
 * frames, and the motion would alias into jumps or stand still.
 */
export function loopCycles(total: number, msPerCycle: number, frames: number): number {
  const most = Math.max(1, Math.floor(frames / 6));
  return Math.min(most, Math.max(1, Math.round(total / msPerCycle)));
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
