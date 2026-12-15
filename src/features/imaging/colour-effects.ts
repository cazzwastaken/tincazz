import { animate, loopCycles, mapPagePixels } from './effect-kit.js';
import type { FrameBudget, Frames } from './frames.js';
import { forRowSlices } from './raster.js';

// Colour effects beyond invert, greyscale and tint: hue rotation, posterizing and the cycling
// rainbow. Each keeps alpha.

/** A still image becomes this many frames of `delay` ms for `rainbow`, one full cycle. */
const rainbowMotion = { frames: 24, delay: 50, msPerCycle: 1200 } as const;

/**
 * Writes the colour at `i` of `src` with its hue turned by `shift` sextants (6 is a full turn) into
 * `dst`. Lightness and saturation are kept exactly (the largest and smallest channel stay), so a
 * grey pixel is unchanged.
 */
function shiftHue(src: Buffer, dst: Buffer, i: number, shift: number): void {
  const r = src[i] ?? 0;
  const g = src[i + 1] ?? 0;
  const b = src[i + 2] ?? 0;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  if (chroma === 0) {
    dst[i] = r;
    dst[i + 1] = g;
    dst[i + 2] = b;
    return;
  }
  let hue: number;
  if (max === r) hue = (g - b) / chroma;
  else if (max === g) hue = (b - r) / chroma + 2;
  else hue = (r - g) / chroma + 4;
  writeHue(dst, i, (((hue + shift) % 6) + 6) % 6, max, chroma);
}

/** Writes the colour of `hue` (0-6) whose largest channel is `max` and range `chroma`. */
function writeHue(dst: Buffer, i: number, hue: number, max: number, chroma: number): void {
  const min = max - chroma;
  const sector = Math.floor(hue);
  // Rounded once here: the channel written is always one of max, mid and min.
  const mid = Math.round(min + chroma * (1 - Math.abs((hue % 2) - 1)));
  // Per sector, which channel takes max, mid and min (no arrays: this runs per pixel).
  if (sector === 0) {
    dst[i] = max;
    dst[i + 1] = mid;
    dst[i + 2] = min;
  } else if (sector === 1) {
    dst[i] = mid;
    dst[i + 1] = max;
    dst[i + 2] = min;
  } else if (sector === 2) {
    dst[i] = min;
    dst[i + 1] = max;
    dst[i + 2] = mid;
  } else if (sector === 3) {
    dst[i] = min;
    dst[i + 1] = mid;
    dst[i + 2] = max;
  } else if (sector === 4) {
    dst[i] = mid;
    dst[i + 1] = min;
    dst[i + 2] = max;
  } else {
    dst[i] = max;
    dst[i + 1] = min;
    dst[i + 2] = mid;
  }
}

/** Turns every colour's hue by `degrees`, keeping its lightness and saturation. */
export function hue(frames: Frames, degrees: number, signal: AbortSignal | undefined) {
  const shift = (degrees / 60) % 6;
  const row = frames.width * 4;
  return mapPagePixels(frames, signal, (src, dst, _index, start, end) => {
    for (let i = start * row; i < end * row; i += 4) {
      shiftHue(src, dst, i, shift);
      dst[i + 3] = src[i + 3] ?? 0;
    }
  });
}

/** The value each byte becomes with `levels` evenly spaced levels per channel. */
export function posterizeLevels(levels: number): Uint8Array {
  const steps = levels - 1;
  return Uint8Array.from({ length: 256 }, (_, v) =>
    Math.round((Math.round((v * steps) / 255) * 255) / steps),
  );
}

/**
 * Flattens each channel to `levels` levels, for a poster or screen-print look. A byte table run
 * one page at a time, with `signal` checked between pages.
 */
export function posterize(
  frames: Frames,
  levels: number,
  signal: AbortSignal | undefined,
): Promise<Frames> {
  const table = posterizeLevels(levels);
  const row = frames.width * 4;
  return mapPagePixels(frames, signal, (src, dst, _index, start, end) => {
    for (let i = start * row; i < end * row; i += 4) {
      dst[i] = table[src[i] ?? 0] ?? 0;
      dst[i + 1] = table[src[i + 1] ?? 0] ?? 0;
      dst[i + 2] = table[src[i + 2] ?? 0] ?? 0;
      dst[i + 3] = src[i + 3] ?? 0;
    }
  });
}

/**
 * Cycles through the rainbow: every colour's hue turns a full circle over the loop, and the
 * colourless parts (greys, white, a black and white meme) are washed in the same moving colour,
 * so they change too. A still becomes one 1.2 s cycle; an animation cycles about that often over
 * its playback.
 *
 * A near-grey pixel (JPEG noise, an anti-aliased edge) has a hue that means nothing, so it blends
 * from the cycle's colour towards its own turned hue by how colourful it is: neighbours a level or
 * two apart stay a level or two apart, with no random blotches or coloured outlines.
 */
export function rainbow(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  const row = frames.width * 4;
  return animate(
    frames,
    rainbowMotion,
    signal,
    async ({ page, index, count, total }) => {
      const cycles = loopCycles(total, rainbowMotion.msPerCycle, count);
      const shift = ((6 * cycles * index) / count) % 6;
      const out = Buffer.alloc(page.length);
      // One scratch pixel per frame (frames are drawn several at a time): the cycle's colour.
      const cycle = Buffer.alloc(4);
      await forRowSlices(
        frames.width,
        frames.pageHeight,
        (start, end) => rainbowPixels(page, out, cycle, shift, start * row, end * row),
        { signal },
      );
      return out;
    },
    budget,
  );
}

/** Rainbow's bytes `from` to `to` of a page, turned by `shift` sixths (`cycle` is scratch). */
function rainbowPixels(
  page: Buffer,
  out: Buffer,
  cycle: Buffer,
  shift: number,
  from: number,
  to: number,
): void {
  for (let i = from; i < to; i += 4) {
    const r = page[i] ?? 0;
    const g = page[i + 1] ?? 0;
    const b = page[i + 2] ?? 0;
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    // Washed: at least 55% of its brightness as colour, so greys and white take the hue.
    const washed = Math.max(chroma, Math.round(max * 0.55));
    if (chroma === washed) {
      shiftHue(page, out, i, shift);
    } else {
      // The cycle's hue (red at the start) at the washed strength, which a pure grey takes...
      writeHue(cycle, 0, shift, max, washed);
      if (chroma === 0) {
        out[i] = cycle[0] ?? 0;
        out[i + 1] = cycle[1] ?? 0;
        out[i + 2] = cycle[2] ?? 0;
      } else {
        // ...mixed with its own hue turned (at the same strength) by how colourful it is.
        let own: number;
        if (max === r) own = (g - b) / chroma;
        else if (max === g) own = (b - r) / chroma + 2;
        else own = (r - g) / chroma + 4;
        writeHue(out, i, (((own + shift) % 6) + 6) % 6, max, washed);
        const w = chroma / washed;
        out[i] = Math.round((out[i] ?? 0) * w + (cycle[0] ?? 0) * (1 - w));
        out[i + 1] = Math.round((out[i + 1] ?? 0) * w + (cycle[1] ?? 0) * (1 - w));
        out[i + 2] = Math.round((out[i + 2] ?? 0) * w + (cycle[2] ?? 0) * (1 - w));
      }
    }
    out[i + 3] = page[i + 3] ?? 0;
  }
}
