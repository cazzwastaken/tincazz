import type { DecodeOptions } from '../decode.js';
import { budgetFrames, type FrameBudget, type Frames, fullBudget } from '../frames.js';
import { blendOver, type Raster, renderPages } from '../raster.js';
import {
  clamp,
  coverPage,
  label,
  photoBox,
  seeded,
  svgDoc,
  svgFonts,
  svgRaster,
  tickTimeline,
} from './draw.js';

/**
 * A still source shakes for `frames` frames of `delay` ms, looping. An animation plays at `delay`
 * to `maxDelay` ms a frame, in at most `maxFrames` frames: a long one shows its first two seconds,
 * looping, so the shake stays fast. A GIF whose first frame lasts two seconds or more is decoded as
 * that one frame, so it shakes like a still. Every frame of a shake is new, so the frame cap keeps the GIF
 * encode of a long animation within the job time.
 */
export const triggeredCycle = { frames: 10, delay: 20, maxDelay: 40, maxFrames: 50 } as const;

/** Width of the output for a ladder rung: 288 px at the first rungs (Dank Memer's is 256). */
export function triggeredSize(maxWidth: number): number {
  return Math.min(288, Math.round(maxWidth * 0.5625));
}

/** How far the photo shakes each way, in px, for an output `size` wide. */
export function triggeredJitter(size: number): number {
  return Math.max(2, Math.round(size * 0.055));
}

/**
 * Decode a little wider than the output, so the shaking photo never shows its edges, and only the
 * start of an animation that the shake plays (`triggeredCycle`), at most one page per output frame.
 */
export function triggeredDecode(maxWidth: number, signal?: AbortSignal): DecodeOptions {
  const size = triggeredSize(maxWidth);
  return {
    maxWidth: size + 2 * triggeredJitter(size),
    upscale: true,
    maxFrames: () => triggeredCycle.maxFrames,
    firstMs: triggeredCycle.maxDelay * triggeredCycle.maxFrames,
    signal,
  };
}

/** Banner height for an output `size` wide. */
export function triggeredBannerHeight(size: number): number {
  return Math.max(12, Math.round(size * 0.2));
}

/** The red banner, wider and taller than its slot so it can shake without showing an edge. */
async function banner(width: number, height: number): Promise<Raster> {
  const base = await svgRaster(
    svgDoc(
      width,
      height,
      `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ff3b2f"/><stop offset="0.55" stop-color="#d4140b"/><stop offset="1" stop-color="#8e0600"/>
      </linearGradient></defs>
      <rect width="${width}" height="${height}" fill="url(#g)"/>
      <rect width="${width}" height="${Math.max(2, Math.round(height * 0.07))}" fill="#160000"/>
      <rect y="${Math.round(height * 0.07)}" width="${width}" height="${Math.max(1, Math.round(height * 0.04))}" fill="#ff8a70" opacity="0.7"/>`,
    ),
  );
  const text = await label(
    'TRIGGERED',
    {
      family: svgFonts.display,
      weight: 900,
      fill: '#ffffff',
      stroke: '#1a0000',
      strokeEm: 0.12,
      spacingEm: 0.04,
      skew: -8,
    },
    { width: Math.round(width * 0.78), height: Math.round(height * 0.62) },
  );
  // A hard drop shadow under the letters, then the letters.
  const shadow: Raster = { ...text, data: Buffer.from(text.data) };
  for (let i = 0; i < shadow.data.length; i += 4) {
    shadow.data[i] = 40;
    shadow.data[i + 1] = 0;
    shadow.data[i + 2] = 0;
  }
  const left = Math.round((width - text.width) / 2);
  const top = Math.round((height - text.height) / 2 + height * 0.03);
  const off = Math.max(1, Math.round(height * 0.05));
  blendOver(base.data, base, shadow, left + off, top + off);
  blendOver(base.data, base, text, left, top);
  return base;
}

/**
 * Triggered: the photo shaking hard under a red tint with a colour split, over a shaking red
 * "TRIGGERED" banner. A still source makes a fast looping GIF; an animation keeps playing while
 * it shakes. The shakes are seeded, so a render is the same every time.
 */
export async function applyTriggered(
  frames: Frames,
  maxWidth: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  const size = triggeredSize(maxWidth);
  const jitter = triggeredJitter(size);
  const area = photoBox(frames, size, 0.75, 1.25);
  const bannerHeight = triggeredBannerHeight(size);
  const width = size;
  const height = area.height + bannerHeight;
  const photo = { width: size + 2 * jitter, height: area.height + 2 * jitter };
  const bannerRaster = await banner(width + 2 * jitter, bannerHeight + 2 * jitter);
  signal?.throwIfAborted();

  const { source, delay } = tickTimeline(
    frames.pages > 1 ? frames.delay : [],
    triggeredCycle.delay,
    triggeredCycle.frames,
    Math.min(triggeredCycle.maxFrames, budgetFrames(width * height, budget)),
    triggeredCycle.maxDelay,
  );
  const random = seeded(0x7a1663);
  const shakes = source.map(() => ({
    dx: Math.round((random() * 2 - 1) * jitter),
    dy: Math.round((random() * 2 - 1) * jitter),
    bx: Math.round((random() * 2 - 1) * jitter * 0.6),
    by: Math.round((random() * 2 - 1) * jitter * 0.35),
    split: 1 + Math.floor(random() * Math.max(1, jitter / 4)),
  }));
  // Each source page cover-cropped once, then reused by every frame that shows it. The promise is
  // cached, so frames rendered at the same time share one crop.
  const covered = new Map<number, Promise<Buffer>>();
  const pageFor = (index: number) => {
    let page = covered.get(index);
    if (page === undefined) {
      page = coverPage(frames, index, photo.width, photo.height);
      covered.set(index, page);
    }
    return page;
  };
  const canvas = { width, height };
  const data = await renderPages(
    { width, pageHeight: height },
    source.length,
    signal,
    async (k) => {
      const src = await pageFor(source[k] ?? 0);
      const { dx = 0, dy = 0, bx = 0, by = 0, split = 1 } = shakes[k] ?? {};
      const out = Buffer.alloc(width * height * 4);
      // The photo covers the whole canvas (the banner hides its lower part), shifted by the shake.
      const ox = jitter - dx;
      const oy = jitter - dy;
      const rowBytes = photo.width * 4;
      for (let y = 0; y < height; y++) {
        const row = clamp(y + oy, 0, photo.height - 1) * rowBytes;
        for (let x = 0; x < width; x++) {
          const sx = x + ox;
          const c = row + sx * 4;
          const t = (src[c + 3] ?? 0) / 255;
          // Red from one side, blue from the other: a quick chromatic split. Transparent parts
          // show a dark red.
          const r = (src[row + Math.min(photo.width - 1, sx + split) * 4] ?? 0) * t + 70 * (1 - t);
          const g = (src[c + 1] ?? 0) * t;
          const b = (src[row + Math.max(0, sx - split) * 4 + 2] ?? 0) * t;
          const luma = 0.3 * r + 0.59 * g + 0.11 * b;
          const i = (y * width + x) * 4;
          out[i] = Math.min(255, Math.round(luma * 0.62 + r * 0.38 + 58));
          out[i + 1] = Math.round(g * 0.3 + luma * 0.06);
          out[i + 2] = Math.round(b * 0.28 + luma * 0.06);
          out[i + 3] = 255;
        }
      }
      blendOver(out, canvas, bannerRaster, -jitter + bx, area.height - jitter + by);
      return out;
    },
  );
  return { data, width, pageHeight: height, pages: source.length, delay, loop: 0 };
}
