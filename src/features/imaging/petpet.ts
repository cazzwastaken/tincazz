import sharp from 'sharp';
import { limits } from './config.js';
import { type Frames, pageOf } from './frames.js';
import { blendOver, type Raster, rawInput, renderPages } from './raster.js';

/** One pat: this many frames of `delay` ms. */
export const petpetCycle = { frames: 10, delay: 60 } as const;

/** The square canvas for a ladder rung: 256 px at the first rungs, smaller after. */
export function petpetSize(maxWidth: number): number {
  return Math.min(256, Math.round(maxWidth / 2));
}

/** How far the pat presses at frame `index` of the cycle: 0 at rest to 1 fully squished. */
export function petpetSqueeze(index: number): number {
  return (1 - Math.cos((2 * Math.PI * index) / petpetCycle.frames)) / 2;
}

/** The image's box in a `size` canvas at squeeze `s`: wider and shorter, standing on the bottom. */
export function petpetBox(size: number, s: number) {
  const base = size * 0.74;
  const width = Math.round(base * (1 + 0.14 * s));
  const height = Math.round(base * (1 - 0.24 * s));
  return { left: Math.round(size * 0.55 - width / 2), top: size - height, width, height };
}

const skin = '#f6c7a3';
const ink = '#4a2c1d';

/**
 * An original cartoon hand reaching in from the top left, palm down, fingers resting on the head.
 * Drawn in a 100 x 100 box, moved down by `dy` units.
 */
function handSvg(size: number, dy: number): Buffer {
  const finger = (x: number, length: number) =>
    `<rect x="${x}" y="10" width="10" height="${length}" rx="5"/>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <g transform="translate(0 ${dy.toFixed(2)}) rotate(-6 58 14)" stroke-linecap="round" stroke-linejoin="round">
    <path d="M44 8 L6 -30" stroke="${ink}" stroke-width="24"/>
    <path d="M44 8 L6 -30" stroke="${skin}" stroke-width="19.5"/>
    <g fill="${skin}" stroke="${ink}" stroke-width="2.2">
      <ellipse cx="58" cy="13" rx="27" ry="11"/>
      ${finger(36, 22)}
      ${finger(47, 25)}
      ${finger(58, 24)}
      ${finger(69, 20)}
      <rect x="22" y="4" width="9" height="20" rx="4.5" transform="rotate(28 26 6)"/>
    </g>
    <path d="M50 6 q8 -3 16 0" fill="none" stroke="${ink}" stroke-width="1.4" opacity="0.6"/>
  </g>
</svg>`);
}

async function handFrames(size: number): Promise<Raster[]> {
  const rest = petpetBox(size, 0).top;
  const hands: Raster[] = [];
  for (let k = 0; k < petpetCycle.frames; k++) {
    const s = petpetSqueeze(k);
    // The hand follows the top of the head, and lifts a little more when it lets go.
    const dyPx = petpetBox(size, s).top - rest - size * 0.05 * (1 - s);
    const { data, info } = await sharp(handSvg(size, (dyPx * 100) / size))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    hands.push({ data, width: info.width, height: info.height });
  }
  return hands;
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
 * Petpet: the image (cropped to its centred square) squished in a loop under a patting hand, on a
 * transparent `size` x `size` canvas.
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
      const box = petpetBox(size, petpetSqueeze(phase));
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
      if (hand) blendOver(out, canvas, hand, 0, 0);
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
