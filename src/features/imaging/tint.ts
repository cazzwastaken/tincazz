import { mapBytes } from './effect-kit.js';
import type { Rgb } from './effect-params.js';
import type { Frames } from './frames.js';

/** Luma weights, the same as `greyscale`. */
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * The colour each of the 256 luma levels becomes under `colour`: black stays black, white stays
 * white, and the colour itself sits at its own luma, with straight ramps between. Every output has
 * the luma of its input (the ramps are linear in each channel), so shading and contrast survive.
 */
export function tintRamp(colour: Rgb): Uint8Array {
  const { r, g, b } = colour;
  const lc = luma(r, g, b);
  const ramp = new Uint8Array(256 * 3);
  for (let level = 0; level < 256; level++) {
    let out: [number, number, number];
    if (level <= lc) {
      const t = lc === 0 ? 0 : level / lc;
      out = [r * t, g * t, b * t];
    } else {
      const t = (level - lc) / (255 - lc);
      out = [r + (255 - r) * t, g + (255 - g) * t, b + (255 - b) * t];
    }
    ramp[level * 3] = Math.round(out[0]);
    ramp[level * 3 + 1] = Math.round(out[1]);
    ramp[level * 3 + 2] = Math.round(out[2]);
  }
  return ramp;
}

/** Recolours every pixel in shades of `colour`, by its brightness (a colourize); alpha is kept. */
export function tint(frames: Frames, colour: Rgb, signal?: AbortSignal): Promise<Frames> {
  const ramp = tintRamp(colour);
  return mapBytes(
    frames,
    (src, dst, i) => {
      const level = Math.round(luma(src[i] ?? 0, src[i + 1] ?? 0, src[i + 2] ?? 0)) * 3;
      dst[i] = ramp[level] ?? 0;
      dst[i + 1] = ramp[level + 1] ?? 0;
      dst[i + 2] = ramp[level + 2] ?? 0;
    },
    signal,
  );
}
