import {
  loopCycles,
  motionFrames,
  motionLoop,
  spreadDelay,
  stillFrameCount,
} from './effect-kit.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  pageOf,
  samplePlan,
} from './frames.js';
import { yieldToLoop } from './raster.js';

// The warp engine behind the `warp` effects. A warp is an inverse map: for every output pixel, the
// point of the source it shows. The engine samples that point with bilinear filtering on
// premultiplied alpha (so transparent pixels never bleed a dark fringe into their neighbours),
// computes a map once and reuses it for consecutive frames that share it (every frame of a GIF
// under a pose warp), and works in slices of rows with a turn of the event loop between them:
// warps are plain JavaScript, so without those turns a long animation would block the gateway
// heartbeat and every other command until it finished.

/**
 * How a warp's output is drawn: `lit` when its fields also write light (a rippled surface catching
 * the light), which brightens or darkens each pixel. A sample outside the source reads its nearest
 * edge pixel.
 */
export interface WarpLook {
  lit?: boolean;
}

/**
 * A warp's inverse map for one frame size. It writes the source point of every output pixel in
 * rows `from` to `to` (exclusive) into `xy`, x then y for each pixel in row order, in source pixels
 * with a pixel's centre at +0.5 (the identity map of pixel x, y is x + 0.5, y + 0.5). A lit warp's
 * field also writes each pixel's light into `light`, from -1 (black) through 0 (unchanged) to 1
 * (white).
 */
export type WarpField = (xy: Float32Array, from: number, to: number, light?: Float32Array) => void;

/**
 * About this many pixels are warped between two turns of the event loop: a few milliseconds of
 * work, so the gateway heartbeat, timers and other commands are never held up for long.
 */
export const warpSlicePixels = 1 << 15;

/**
 * Rows of a `width`-pixel frame warped between two turns of the event loop: at least two, so the
 * first slice of a map has the second row that `sampleRows` reads the first one's step from.
 */
export function warpSliceRows(width: number): number {
  return Math.max(2, Math.floor(warpSlicePixels / Math.max(1, width)));
}

/** The identity map of a `width`-pixel frame: every pixel shows itself. */
export function identityField(width: number): WarpField {
  return (xy, from, to, light) => {
    for (let y = from, m = from * width * 2; y < to; y++) {
      for (let x = 0; x < width; x++, m += 2) {
        xy[m] = x + 0.5;
        xy[m + 1] = y + 0.5;
      }
    }
    light?.fill(0, from * width, to * width);
  };
}

/**
 * Where a map shrinks the source (an output pixel spans more than `supersample.from` source pixels,
 * as in a strong swirl's middle), a pixel averages 2 x 2 points spread over its footprint, or 3 x 3
 * past `supersample.three`: one point would skip whole lines of line art and text and alias into
 * moiré. Elsewhere one point is enough, so most of a frame costs no more.
 */
export const supersample = { from: 1.5, three: 3 } as const;

/**
 * Adds the bilinear sample of `src` at `u`, `v` (pixel centres on whole numbers; outside the
 * source reads its nearest edge pixel) to `sum`, premultiplied: red, green and blue times alpha,
 * then alpha.
 */
function tap(
  src: Uint8Array,
  width: number,
  height: number,
  u: number,
  v: number,
  sum: Float64Array,
): void {
  const maxX = width - 1;
  const maxY = height - 1;
  let x0 = Math.floor(u);
  let y0 = Math.floor(v);
  const fx = u - x0;
  const fy = v - y0;
  let x1 = x0 + 1;
  let y1 = y0 + 1;
  if (x0 < 0 || y0 < 0 || x1 > maxX || y1 > maxY) {
    x0 = Math.min(maxX, Math.max(0, x0));
    x1 = Math.min(maxX, Math.max(0, x1));
    y0 = Math.min(maxY, Math.max(0, y0));
    y1 = Math.min(maxY, Math.max(0, y1));
  }
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  // Premultiply: each tap counts by its weight times its alpha.
  const a00 = (1 - fx) * (1 - fy) * (src[i00 + 3] ?? 0);
  const a10 = fx * (1 - fy) * (src[i10 + 3] ?? 0);
  const a01 = (1 - fx) * fy * (src[i01 + 3] ?? 0);
  const a11 = fx * fy * (src[i11 + 3] ?? 0);
  sum[0] =
    (sum[0] ?? 0) +
    (src[i00] ?? 0) * a00 +
    (src[i10] ?? 0) * a10 +
    (src[i01] ?? 0) * a01 +
    (src[i11] ?? 0) * a11;
  sum[1] =
    (sum[1] ?? 0) +
    (src[i00 + 1] ?? 0) * a00 +
    (src[i10 + 1] ?? 0) * a10 +
    (src[i01 + 1] ?? 0) * a01 +
    (src[i11 + 1] ?? 0) * a11;
  sum[2] =
    (sum[2] ?? 0) +
    (src[i00 + 2] ?? 0) * a00 +
    (src[i10 + 2] ?? 0) * a10 +
    (src[i01 + 2] ?? 0) * a01 +
    (src[i11 + 2] ?? 0) * a11;
  sum[3] = (sum[3] ?? 0) + a00 + a10 + a01 + a11;
}

/**
 * Samples `src` (straight-alpha RGBA, `width` x `height`) at the points in `xy` for rows `from` to
 * `to` of `dst`. Bilinear on premultiplied alpha: each tap's colour is weighted by its coverage
 * and the sum divided by the total, so a half-transparent edge keeps its colour. A point on a
 * pixel's centre gives that pixel exactly; a point outside the source reads its nearest edge pixel.
 * Where the map shrinks the source, several points per pixel are averaged (`supersample`); how far
 * apart they go comes from the map's step to the previous pixel and row (the next one at the first
 * column or row), so the rows before `to` (and row `from` - 1 or 1) must be in `xy` already.
 */
export function sampleRows(
  src: Uint8Array,
  dst: Uint8ClampedArray,
  width: number,
  height: number,
  xy: Float32Array,
  from: number,
  to: number,
): void {
  const sum = new Float64Array(4);
  const row = width * 2;
  const far = supersample.from * supersample.from;
  const farther = supersample.three * supersample.three;
  for (let y = from, m = from * row, o = from * width * 4; y < to; y++) {
    // The step to the previous row, or to the next from the first (none in a one-row frame).
    const dy = y > 0 ? -row : height > 1 ? row : 0;
    for (let x = 0; x < width; x++, m += 2, o += 4) {
      const u = (xy[m] ?? 0) - 0.5;
      const v = (xy[m + 1] ?? 0) - 0.5;
      const dx = x > 0 ? -2 : width > 1 ? 2 : 0;
      // How far the source moves for one output pixel across and down.
      const ux = u + 0.5 - (xy[m + dx] ?? 0);
      const vx = v + 0.5 - (xy[m + dx + 1] ?? 0);
      const uy = u + 0.5 - (xy[m + dy] ?? 0);
      const vy = v + 0.5 - (xy[m + dy + 1] ?? 0);
      const span = Math.max(ux * ux + vx * vx, uy * uy + vy * vy);
      if (!(span > far)) {
        // One point, the common case, inline: most pixels of most warps come this way.
        const maxX = width - 1;
        const maxY = height - 1;
        let x0 = Math.floor(u);
        let y0 = Math.floor(v);
        const fx = u - x0;
        const fy = v - y0;
        let x1 = x0 + 1;
        let y1 = y0 + 1;
        if (x0 < 0 || y0 < 0 || x1 > maxX || y1 > maxY) {
          x0 = Math.min(maxX, Math.max(0, x0));
          x1 = Math.min(maxX, Math.max(0, x1));
          y0 = Math.min(maxY, Math.max(0, y0));
          y1 = Math.min(maxY, Math.max(0, y1));
        }
        const i00 = (y0 * width + x0) * 4;
        const i10 = (y0 * width + x1) * 4;
        const i01 = (y1 * width + x0) * 4;
        const i11 = (y1 * width + x1) * 4;
        const a00 = (1 - fx) * (1 - fy) * (src[i00 + 3] ?? 0);
        const a10 = fx * (1 - fy) * (src[i10 + 3] ?? 0);
        const a01 = (1 - fx) * fy * (src[i01 + 3] ?? 0);
        const a11 = fx * fy * (src[i11 + 3] ?? 0);
        const alpha = a00 + a10 + a01 + a11;
        if (!(alpha > 0)) {
          dst[o] = 0;
          dst[o + 1] = 0;
          dst[o + 2] = 0;
          dst[o + 3] = 0;
          continue;
        }
        const k = 1 / alpha;
        dst[o] =
          ((src[i00] ?? 0) * a00 +
            (src[i10] ?? 0) * a10 +
            (src[i01] ?? 0) * a01 +
            (src[i11] ?? 0) * a11) *
          k;
        dst[o + 1] =
          ((src[i00 + 1] ?? 0) * a00 +
            (src[i10 + 1] ?? 0) * a10 +
            (src[i01 + 1] ?? 0) * a01 +
            (src[i11 + 1] ?? 0) * a11) *
          k;
        dst[o + 2] =
          ((src[i00 + 2] ?? 0) * a00 +
            (src[i10 + 2] ?? 0) * a10 +
            (src[i01 + 2] ?? 0) * a01 +
            (src[i11 + 2] ?? 0) * a11) *
          k;
        dst[o + 3] = alpha;
        continue;
      }
      // The points sit at the middles of an n x n split of the pixel, along the map's steps.
      const n = span > farther ? 3 : 2;
      sum.fill(0);
      for (let j = 0; j < n; j++) {
        const oy = (j + 0.5) / n - 0.5;
        for (let i = 0; i < n; i++) {
          const ox = (i + 0.5) / n - 0.5;
          tap(src, width, height, u + ox * ux + oy * uy, v + ox * vx + oy * vy, sum);
        }
      }
      const alpha = sum[3] ?? 0;
      if (!(alpha > 0)) {
        dst[o] = 0;
        dst[o + 1] = 0;
        dst[o + 2] = 0;
        dst[o + 3] = 0;
        continue;
      }
      const k = 1 / alpha;
      dst[o] = (sum[0] ?? 0) * k;
      dst[o + 1] = (sum[1] ?? 0) * k;
      dst[o + 2] = (sum[2] ?? 0) * k;
      dst[o + 3] = alpha / (n * n);
    }
  }
}

/**
 * Lights rows `from` to `to` of `dst` (`width` pixels each): towards white where `light` is above 0,
 * towards black below it. Alpha is kept.
 */
export function lightRows(
  dst: Uint8ClampedArray,
  light: Float32Array,
  width: number,
  from: number,
  to: number,
): void {
  for (let i = from * width, o = i * 4, end = to * width; i < end; i++, o += 4) {
    const v = light[i] ?? 0;
    if (v > 0) {
      for (let c = o; c < o + 3; c++) dst[c] = (dst[c] ?? 0) + (255 - (dst[c] ?? 0)) * v;
    } else if (v < 0) {
      for (let c = o; c < o + 3; c++) dst[c] = (dst[c] ?? 0) * (1 + v);
    }
  }
}

/** How a warp turns source frames into output frames. */
export interface WarpPlan {
  /** the source page of each output frame */
  source: readonly number[];
  /** the delay of each output frame, in ms */
  delay: number[];
  loop: number;
  look: WarpLook;
  /**
   * The map of output frame `index`. Consecutive frames that get the same field object share its
   * map, computed once.
   */
  field: (index: number) => WarpField;
}

/**
 * Warps `frames` by `plan`, a slice of rows at a time with a turn of the event loop between
 * slices. `signal` is checked at each turn.
 */
export async function warpFrames(
  frames: Frames,
  plan: WarpPlan,
  signal: AbortSignal | undefined,
): Promise<Frames> {
  const { width, pageHeight } = frames;
  const pageBytes = width * pageHeight * 4;
  const count = plan.source.length;
  const data = Buffer.alloc(pageBytes * count);
  const out = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  const xy = new Float32Array(width * pageHeight * 2);
  const light = plan.look.lit ? new Float32Array(width * pageHeight) : undefined;
  const rows = warpSliceRows(width);
  let mapped: WarpField | undefined;
  for (let index = 0; index < count; index++) {
    const field = plan.field(index);
    const fresh = field !== mapped;
    mapped = undefined; // a cancelled or failed page leaves no half-built map behind
    const src = pageOf(frames, plan.source[index] ?? 0);
    const dst = out.subarray(index * pageBytes, (index + 1) * pageBytes);
    for (let from = 0; from < pageHeight; from += rows) {
      const to = Math.min(pageHeight, from + rows);
      if (fresh) field(xy, from, to, light);
      sampleRows(src, dst, width, pageHeight, xy, from, to);
      if (light) lightRows(dst, light, width, from, to);
      await yieldToLoop();
      signal?.throwIfAborted();
    }
    mapped = field;
  }
  return { ...frames, data, pages: count, delay: plan.delay, loop: plan.loop };
}

/** The same warp on every frame, its map computed once. Timing and size are kept. */
export function warpEvery(
  frames: Frames,
  field: WarpField,
  look: WarpLook,
  signal: AbortSignal | undefined,
): Promise<Frames> {
  return warpFrames(
    frames,
    {
      source: Array.from({ length: frames.pages }, (_, page) => page),
      delay: [...frames.delay],
      loop: frames.loop,
      look,
      field: () => field,
    },
    signal,
  );
}

/**
 * How a still image eases into a warp and back: a moment unwarped, `ease` steps in, a hold at full
 * strength, and the same steps back out, looping. Twelve frames: the GIF encode, not the warp, is
 * most of a job (about 0.1 s a frame of a 512 px photo, three times the warp's).
 */
export const poseTiming = { restMs: 400, ease: 6, stepMs: 60, holdMs: 1400 } as const;

/** Smooth start and stop between 0 and 1. */
export const easeInOut = (t: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, t)))) / 2;

/**
 * The amount (0 to 1) and delay of each frame of a still's pose loop (see `poseTiming`), in at
 * most `frames` frames (`2 * poseTiming.ease`, twelve, by default). Fewer frames take fewer,
 * longer steps over the same loop; a single frame is the warp at full strength.
 */
export function poseTimeline(
  frames: number = 2 * poseTiming.ease,
): { amount: number; delay: number }[] {
  const { restMs, ease, stepMs, holdMs } = poseTiming;
  if (frames < 2) return [{ amount: 1, delay: 0 }];
  const steps = Math.min(ease, Math.floor(frames / 2)) - 1;
  // Each way, the steps take as long as the full timeline's; with none, the rest and hold do.
  const easeMs = (ease - 1) * stepMs;
  const delays = steps > 0 ? spreadDelay(easeMs, steps) : [];
  const amounts = Array.from({ length: steps }, (_, i) => easeInOut((i + 1) / (steps + 1)));
  const spare = steps > 0 ? 0 : easeMs;
  return [
    { amount: 0, delay: restMs + spare },
    ...amounts.map((amount, i) => ({ amount, delay: delays[i] ?? 0 })),
    { amount: 1, delay: holdMs + spare },
    ...amounts.map((amount, i) => ({ amount, delay: delays[i] ?? 0 })).reverse(),
  ];
}

/**
 * The pose loop of a still of this size: `poseTimeline` cut to the frames that fit the encode
 * budget (`stillFrameCount`), so a tall still never renders frames the encode would drop.
 */
export function stillPose(
  frames: Pick<Frames, 'width' | 'pageHeight'>,
  budget: FrameBudget = fullBudget,
): { amount: number; delay: number }[] {
  return poseTimeline(stillFrameCount(frames, 2 * poseTiming.ease, budget));
}

/**
 * A warp with a strength, `fieldAt(amount)` for an amount from 0 (none) to 1 (full). A still
 * eases into it, holds it and eases back out, looping (`stillPose`); an animation keeps its
 * timing and gets the full warp on each frame, its map computed once, on only the frames the
 * budget keeps (sampled evenly, `samplePlan`), so none is warped for the encode to drop.
 */
export function poseWarp(
  frames: Frames,
  fieldAt: (amount: number) => WarpField,
  look: WarpLook,
  signal: AbortSignal | undefined,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  if (frames.pages > 1) {
    const field = fieldAt(1);
    const kept = samplePlan(frames, budgetFrames(frames.width * frames.pageHeight, budget));
    return warpFrames(frames, { ...kept, loop: frames.loop, look, field: () => field }, signal);
  }
  const timeline = stillPose(frames, budget);
  const fields = new Map<number, WarpField>();
  const fieldOf = (amount: number) => {
    let field = fields.get(amount);
    if (!field) {
      field = amount === 0 ? identityField(frames.width) : fieldAt(amount);
      fields.set(amount, field);
    }
    return field;
  };
  return warpFrames(
    frames,
    {
      source: timeline.map(() => 0),
      delay: timeline.map((frame) => frame.delay),
      loop: 0,
      look,
      field: (index) => fieldOf(timeline[index]?.amount ?? 0),
    },
    signal,
  );
}

/**
 * A moving warp, `fieldAt(phase)` for a phase from 0 to 1 of its cycle. A still becomes
 * `still.frames` frames of `still.delay` ms (fewer and longer on a tall one, `motionFrames`), one
 * cycle; an animation (repeated when short, like spin) gets whole cycles of about `still.periodMs`
 * over its length, at most one per 6 frames (`loopCycles`), so the loop is seamless and a slow GIF
 * (a slideshow of 1-2 s frames) still moves from frame to frame.
 */
export function motionWarp(
  frames: Frames,
  still: { frames: number; delay: number; periodMs: number },
  fieldAt: (phase: number) => WarpField,
  look: WarpLook,
  signal: AbortSignal | undefined,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  const { source, delay } = motionFrames(frames, still, budget);
  const count = source.length;
  const total = delay.reduce((sum, d) => sum + d, 0);
  const cycles = loopCycles(total, still.periodMs, count);
  return warpFrames(
    frames,
    {
      source,
      delay,
      loop: motionLoop(frames),
      look,
      // Evenly spaced phases, like the other moving effects: whole cycles over the frames.
      field: (index) => fieldAt(((cycles * index) / count) % 1),
    },
    signal,
  );
}
