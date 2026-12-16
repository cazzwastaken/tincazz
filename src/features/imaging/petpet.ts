import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { limits } from './config.js';
import { type Frames, pageOf } from './frames.js';
import { blendOver, type Raster, rawInput, renderPages } from './raster.js';

/** One pat: the hand sheet's five frames, `delay` ms each (the benisland generator's default). */
export const petpetCycle = { frames: 5, delay: 60 } as const;

/** The square canvas for a ladder rung: 256 px at the first rungs, smaller after. */
export function petpetSize(maxWidth: number): number {
  return Math.min(256, Math.round(maxWidth / 2));
}

/** The hand sheet's frame side: the meme was drawn at 112 px, every position below is in it. */
const grid = 112;

/**
 * The benisland generator's frame offsets, squish and scale: where the image sits in each frame
 * of the pat, in `grid` units. The image is pressed down and wider on frame 2, at rest on 0 and 4.
 */
const pat = {
  x: 14,
  y: 20,
  squish: 1.25,
  scale: 0.875,
  offsets: [
    { x: 0, y: 0, w: 0, h: 0 },
    { x: -4, y: 12, w: 4, h: -12 },
    { x: -12, y: 18, w: 12, h: -18 },
    { x: -8, y: 12, w: 4, h: -12 },
    { x: -4, y: 0, w: 0, h: 0 },
  ],
} as const;

/**
 * Frame `index` of the pat in a `size` canvas: the image's box (it can run past the right and
 * bottom edges, as in the original) and how far the hand is lowered to stay on the head.
 */
export function petpetFrame(size: number, index: number) {
  const offset = pat.offsets[index % pat.offsets.length] ?? pat.offsets[0];
  const left = Math.trunc(pat.x + offset.x * pat.squish * 0.4);
  const top = Math.trunc(pat.y + offset.y * pat.squish * 0.9);
  const width = Math.trunc((grid + offset.w * pat.squish) * pat.scale);
  const height = Math.trunc((grid + offset.h * pat.squish) * pat.scale);
  const handTop = Math.max(0, Math.trunc(top * 0.75 - pat.y - 0.5));
  const k = size / grid;
  return {
    box: {
      left: Math.round(left * k),
      top: Math.round(top * k),
      width: Math.max(1, Math.round(width * k)),
      height: Math.max(1, Math.round(height * k)),
    },
    handTop: Math.round(handTop * k),
  };
}

const handSheet = fileURLToPath(new URL('../../../assets/petpet/hand.png', import.meta.url));
let handSheetData: Promise<Buffer> | undefined;

/** The hand's frames, each scaled to `size` x `size`. The sheet is read once. */
async function handFrames(size: number): Promise<Raster[]> {
  handSheetData ??= readFile(handSheet).catch((error: unknown) => {
    handSheetData = undefined;
    throw error;
  });
  const sheet = await handSheetData;
  return Promise.all(
    Array.from({ length: petpetCycle.frames }, async (_, k) => {
      const { data, info } = await sharp(sheet)
        .extract({ left: k * grid, top: 0, width: grid, height: grid })
        .resize(size, size, { fit: 'fill', kernel: 'lanczos3' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return { data, width: info.width, height: info.height };
    }),
  );
}

/**
 * Output frame count and the source page of each: one cycle for a still image; for an animation,
 * enough whole cycles to play it through once (up to the frame limit), each frame showing the
 * source page that plays at that moment.
 */
export function petpetTimeline(delays: readonly number[]): number[] {
  if (delays.length < 2) return Array.from({ length: petpetCycle.frames }, () => 0);
  const total = delays.reduce((sum, d) => sum + d, 0);
  const maxCycles = Math.max(1, Math.floor(limits.maxFrames / petpetCycle.frames));
  const cycles = Math.min(
    maxCycles,
    Math.max(1, Math.ceil(total / petpetCycle.delay / petpetCycle.frames)),
  );
  const source: number[] = [];
  for (let j = 0; j < cycles * petpetCycle.frames; j++) {
    const t = total > 0 ? (j * petpetCycle.delay) % total : 0;
    let page = 0;
    let end = delays[0] ?? 0;
    while (t >= end && page < delays.length - 1) {
      page++;
      end += delays[page] ?? 0;
    }
    source.push(page);
  }
  return source;
}

/**
 * Petpet: the image (cropped to its centred square) squished in a loop under the classic patting
 * hand (`assets/petpet/hand.png`), on a transparent `size` x `size` canvas.
 */
export async function applyPetpet(
  frames: Frames,
  size: number,
  signal?: AbortSignal,
): Promise<Frames> {
  const hands = await handFrames(size);
  signal?.throwIfAborted();
  const source = petpetTimeline(frames.pages > 1 ? frames.delay : []);
  const side = Math.min(frames.width, frames.pageHeight);
  const crop = {
    left: Math.floor((frames.width - side) / 2),
    top: Math.floor((frames.pageHeight - side) / 2),
    width: side,
    height: side,
  };
  const canvas = { width: size, height: size };
  const data = await renderPages(
    { width: size, pageHeight: size },
    source.length,
    signal,
    async (index) => {
      const phase = index % petpetCycle.frames;
      const { box, handTop } = petpetFrame(size, phase);
      const page = pageOf(frames, source[index] ?? 0);
      const squished = await sharp(page, rawInput(frames.width, frames.pageHeight))
        .extract(crop)
        .resize(box.width, box.height, { fit: 'fill' })
        .ensureAlpha()
        .raw()
        .toBuffer();
      const out = Buffer.alloc(size * size * 4);
      blendOver(
        out,
        canvas,
        { data: squished, width: box.width, height: box.height },
        box.left,
        box.top,
      );
      const hand = hands[phase];
      if (hand) blendOver(out, canvas, hand, 0, handTop);
      return out;
    },
  );
  return {
    data,
    width: size,
    pageHeight: size,
    pages: source.length,
    delay: source.map(() => petpetCycle.delay),
    loop: 0,
  };
}
