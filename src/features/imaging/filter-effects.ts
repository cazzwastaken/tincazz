import sharp from 'sharp';
import { limits } from './config.js';
import { animate, copyAlpha, mapPagePixels, mapPages, seededRandom } from './effect-kit.js';
import type { FrameBudget, Frames } from './frames.js';
import { forRowSlices, rawInput } from './raster.js';

// Filters beyond deepfry, jpeg, pixelate and blur: sharpen, vignette, ordered dithering and the
// (moving) glitch. Each keeps alpha.

/**
 * A still image becomes this many frames of `delay` ms for `glitch`; on an animation each glitch
 * also holds for `delay` ms of playback, so a fast GIF does not flicker faster than a still.
 */
const glitchMotion = { frames: 6, delay: 100 } as const;

/**
 * A 3x3 sharpening kernel (sums to 1): `sharpen()` works in LAB and costs ten times as much. It is
 * fixed rather than following the width, unlike the other filters' sizes: sharpening works on
 * detail one pixel across, and a smaller ladder rung is the same picture resampled with its own
 * one-pixel detail, so the same kernel sharpens it as much (a wider one would only add halos).
 */
const sharpenKernel = [-0.5, -0.5, -0.5, -0.5, 5, -0.5, -0.5, -0.5, -0.5];

export function sharpen(frames: Frames, signal: AbortSignal | undefined): Promise<Frames> {
  return mapPages(frames, signal, async (page, width, height) =>
    copyAlpha(
      page,
      await sharp(page, rawInput(width, height))
        .convolve({ width: 3, height: 3, kernel: sharpenKernel })
        .raw()
        .toBuffer(),
    ),
  );
}

/**
 * How much of each pixel's brightness a vignette keeps, 0-256: all of it in the middle, falling
 * smoothly to about a fifth in the corners (an ellipse that follows the frame's shape).
 */
export function vignetteMask(width: number, height: number): Uint16Array {
  const mask = new Uint16Array(width * height);
  const inner = 0.45;
  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) / height) * 2 - 1;
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      // 0 in the centre, 1 in the corners.
      const d = Math.sqrt((nx * nx + ny * ny) / 2);
      const t = Math.min(1, Math.max(0, (d - inner) / (1 - inner)));
      const fall = t * t * (3 - 2 * t);
      mask[y * width + x] = Math.round(256 * (1 - 0.8 * fall));
    }
  }
  return mask;
}

/** Darkens the edges and corners, like an old lens. */
export function vignette(frames: Frames, signal: AbortSignal | undefined): Promise<Frames> {
  const mask = vignetteMask(frames.width, frames.pageHeight);
  const { width } = frames;
  return mapPagePixels(frames, signal, (src, dst, _index, start, end) => {
    for (let p = start * width, i = p * 4; p < end * width; p++, i += 4) {
      const keep = mask[p] ?? 256;
      dst[i] = ((src[i] ?? 0) * keep) >> 8;
      dst[i + 1] = ((src[i + 1] ?? 0) * keep) >> 8;
      dst[i + 2] = ((src[i + 2] ?? 0) * keep) >> 8;
      dst[i + 3] = src[i + 3] ?? 0;
    }
  });
}

/** The 8x8 Bayer matrix as thresholds strictly between 0 and 1. */
const bayer8 = (() => {
  const base = [
    [0, 32, 8, 40, 2, 34, 10, 42],
    [48, 16, 56, 24, 50, 18, 58, 26],
    [12, 44, 4, 36, 14, 46, 6, 38],
    [60, 28, 52, 20, 62, 30, 54, 22],
    [3, 35, 11, 43, 1, 33, 9, 41],
    [51, 19, 59, 27, 49, 17, 57, 25],
    [15, 47, 7, 39, 13, 45, 5, 37],
    [63, 31, 55, 23, 61, 29, 53, 21],
  ];
  return Float32Array.from(base.flat(), (v) => (v + 0.5) / 64);
})();

/**
 * Ordered (Bayer) dithering to `levels` levels per channel: 2 is the eight-colour retro palette.
 * The pattern's dots are 2 px on every ladder rung (512, 384 and 256 wide), so a smaller rung looks
 * the same: one-pixel dots shimmer into moiré when Discord scales the GIF, and dots that grow with
 * the width (4 px at 512) break a photo up past recognising. Only a source over 640 px wide (never
 * from the ladder) gets bigger ones.
 */
export function dither(frames: Frames, levels: number, signal: AbortSignal | undefined) {
  const { width } = frames;
  const dot = Math.max(2, Math.round(width / 256));
  const steps = levels - 1;
  const step = 255 / steps;
  return mapPagePixels(frames, signal, (src, dst, _index, start, end) => {
    for (let p = start * width, i = p * 4; p < end * width; i += 4, p++) {
      const x = Math.floor((p % width) / dot) & 7;
      const y = Math.floor(Math.floor(p / width) / dot) & 7;
      const threshold = bayer8[y * 8 + x] ?? 0.5;
      for (let c = 0; c < 3; c++) {
        const scaled = ((src[i + c] ?? 0) * steps) / 255;
        const low = Math.floor(scaled);
        dst[i + c] = Math.round(Math.min(steps, low + (scaled - low > threshold ? 1 : 0)) * step);
      }
      dst[i + 3] = src[i + 3] ?? 0;
    }
  });
}

/** One glitched frame: colour channels pulled apart and bands of rows torn sideways. */
interface GlitchFrame {
  /** how far red goes left and blue right, in pixels */
  split: number;
  bands: { top: number; bottom: number; shift: number }[];
}

/**
 * The glitches of `count` frames of a `width` x `height` image, the same every time: most frames
 * tear a few bands, about a third only split the colours a little, so it flickers.
 */
export function glitchFrames(count: number, width: number, height: number): GlitchFrame[] {
  const random = seededRandom(0x6c17c4);
  const unit = Math.max(1, Math.round(width / 100));
  return Array.from({ length: count }, () => {
    const calm = random() < 0.35;
    const split = unit * (calm ? 1 : 2 + Math.floor(random() * 4));
    const bands: GlitchFrame['bands'] = [];
    const tears = calm ? 0 : 2 + Math.floor(random() * 5);
    for (let k = 0; k < tears; k++) {
      const top = Math.floor(random() * height);
      const tall = Math.max(1, Math.round(height * (0.02 + random() * 0.12)));
      const shift = Math.round((random() < 0.5 ? -1 : 1) * width * (0.03 + random() * 0.15));
      bands.push({ top, bottom: Math.min(height, top + tall), shift });
    }
    return { split, bands };
  });
}

/**
 * A digital glitch: red and blue pulled apart sideways and bands of rows torn across (wrapping
 * around), different on every frame but the same every time. A still becomes a short flickering
 * loop.
 */
export function glitch(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  const { width, pageHeight } = frames;
  // Planned for the most frames an output can have; frames past the output's count are unused.
  const plans = glitchFrames(limits.maxFrames, width, pageHeight);
  const rowShift = new Int32Array(pageHeight);
  return animate(
    frames,
    glitchMotion,
    signal,
    async ({ page, start }) => {
      const plan = Math.floor(start / glitchMotion.delay) % plans.length;
      const { split, bands } = plans[plan] ?? { split: 0, bands: [] };
      const shifts = rowShift.slice();
      for (const band of bands) shifts.fill(band.shift, band.top, band.bottom);
      const out = Buffer.alloc(page.length);
      const last = width - 1;
      await forRowSlices(
        width,
        pageHeight,
        (from, to) => {
          for (let y = from; y < to; y++) {
            const row = y * width;
            const shift = shifts[y] ?? 0;
            for (let x = 0; x < width; x++) {
              const sx = (((x - shift) % width) + width) % width;
              const d = (row + x) * 4;
              const centre = (row + sx) * 4;
              out[d] = page[(row + Math.min(last, sx + split)) * 4] ?? 0;
              out[d + 1] = page[centre + 1] ?? 0;
              out[d + 2] = page[(row + Math.max(0, sx - split)) * 4 + 2] ?? 0;
              out[d + 3] = page[centre + 3] ?? 0;
            }
          }
        },
        { signal },
      );
      return out;
    },
    budget,
  );
}
