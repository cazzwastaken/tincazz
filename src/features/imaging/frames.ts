import sharp, { type Sharp } from 'sharp';
import { limits } from './config.js';

/**
 * Decoded frames as one raw RGBA strip: `pages` frames of `width` x `pageHeight` stacked top to
 * bottom. A static image is one frame with delay `[0]`.
 */
export interface Frames {
  data: Buffer;
  width: number;
  pageHeight: number;
  pages: number;
  /** milliseconds per frame, one entry per page */
  delay: number[];
  /** 0 loops forever */
  loop: number;
}

/**
 * Split pages `0..total-1` into `min(total, cap)` consecutive groups whose sizes differ by at most
 * one, spread evenly so the kept frames sample the whole animation.
 */
export function sampleGroups(total: number, cap: number): number[][] {
  const count = Math.min(total, cap);
  const groups: number[][] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * total) / count);
    const end = Math.floor(((i + 1) * total) / count);
    groups.push(Array.from({ length: end - start }, (_, k) => start + k));
  }
  return groups;
}

/** Page `index` of the strip, without copying. */
export function pageOf(frames: Frames, index: number): Buffer {
  const bytes = frames.width * frames.pageHeight * 4;
  return frames.data.subarray(index * bytes, (index + 1) * bytes);
}

/** The strip as a sharp raw input that knows its page height. */
export function toSharp(frames: Frames): Sharp {
  return sharp(frames.data, {
    raw: {
      width: frames.width,
      height: frames.pageHeight * frames.pages,
      channels: 4,
      pageHeight: frames.pageHeight,
    },
  });
}

/** Render `img` to a 4-channel strip of `meta.delay.length` pages. */
export async function fromSharp(img: Sharp, meta: Pick<Frames, 'delay' | 'loop'>): Promise<Frames> {
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pages = meta.delay.length;
  return {
    data,
    width: info.width,
    pageHeight: info.height / pages,
    pages,
    delay: [...meta.delay],
    loop: meta.loop,
  };
}

/**
 * The page a group of `size` pages from `first` shows when frames are dropped: its first, except
 * that an animation that stops (loop count not 0) still ends on its last page, so the last group
 * shows that one.
 */
export function keptPage(frames: Pick<Frames, 'pages' | 'loop'>, first: number, size: number) {
  const last = Math.min(frames.pages, first + size) - 1;
  return frames.loop !== 0 && last === frames.pages - 1 ? last : first;
}

/**
 * The frames an output may have, the encode budget: as many pages as fit `limits.encodePixels`
 * (width x page height x frames), at least one, never more than `frames`. On the first rung of the
 * size ladder `frames` is `limits.maxFrames`; on the later rungs it is the count the first rung
 * encoded, so a narrower rung keeps the same frames at fewer pixels (never more frames because its
 * pages are smaller), and its bytes stay in proportion to its width squared.
 */
export interface FrameBudget {
  readonly frames: number;
}

/** The budget of the ladder's first rung (and of an op run on its own): only the pixels count. */
export const fullBudget: FrameBudget = { frames: limits.maxFrames };

/** How many frames of `pagePixels` pixels `budget` allows (at least 1). */
export function budgetFrames(pagePixels: number, budget: FrameBudget = fullBudget): number {
  const fit = Math.floor(limits.encodePixels / Math.max(1, pagePixels));
  return Math.max(1, Math.min(fit, budget.frames, limits.maxFrames));
}

/**
 * Which pages, and with what delays, `count` frames sampled evenly from `frames` show: the pages
 * split into `count` groups whose sizes differ by at most one (`sampleGroups`), each showing its
 * `keptPage` and lasting as long as its whole group, so the animation plays as long and a loop has
 * no hitch. With `count` at or over the page count every page is kept.
 */
export function samplePlan(
  frames: Pick<Frames, 'pages' | 'delay' | 'loop'>,
  count: number,
): { source: number[]; delay: number[] } {
  const groups = sampleGroups(frames.pages, Math.max(1, count));
  return {
    source: groups.map((group) => keptPage(frames, group[0] ?? 0, group.length)),
    delay: groups.map((group) => group.reduce((sum, page) => sum + (frames.delay[page] ?? 0), 0)),
  };
}

/** Builds a strip from the listed source pages and delays, in that order (copies only those). */
export function pickPages(
  frames: Frames,
  source: readonly number[],
  delay: readonly number[],
): Frames {
  const bytes = frames.width * frames.pageHeight * 4;
  const data = Buffer.alloc(bytes * source.length);
  source.forEach((from, page) => {
    frames.data.copy(data, page * bytes, from * bytes, (from + 1) * bytes);
  });
  return { ...frames, data, pages: source.length, delay: [...delay] };
}

/**
 * At most `count` frames, sampled evenly (`samplePlan`); a strip of no more is returned as it is.
 */
export function sampleFrames(frames: Frames, count: number): Frames {
  if (frames.pages <= count) return frames;
  const { source, delay } = samplePlan(frames, count);
  return pickPages(frames, source, delay);
}

/**
 * Halve the frame count: keep one frame of each pair (`keptPage`: the first, or the very last of
 * an animation that stops) and give it both delays.
 */
export function halveFrames(frames: Frames): Frames {
  const pages = Math.ceil(frames.pages / 2);
  const frameBytes = frames.width * frames.pageHeight * 4;
  const data = Buffer.alloc(frameBytes * pages);
  const delay: number[] = [];
  for (let page = 0; page < pages; page++) {
    const source = keptPage(frames, page * 2, 2);
    frames.data.copy(data, page * frameBytes, source * frameBytes, (source + 1) * frameBytes);
    delay.push((frames.delay[page * 2] ?? 0) + (frames.delay[page * 2 + 1] ?? 0));
  }
  return { ...frames, data, pages, delay };
}
