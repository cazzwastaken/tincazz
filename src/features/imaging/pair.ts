import sharp from 'sharp';
import { limits } from './config.js';
import { encodeGif, type GifTuning, timeLeft } from './encode.js';
import { ImagingError, messages } from './errors.js';
import { budgetFrames, type Frames, halveFrames, sampleFrames } from './frames.js';
import type { Raster } from './raster.js';

/**
 * Two-image ops (`/ship`, `/act`): both avatars are downloaded in one queued job
 * (`producePairImage` in `discord-produce.ts`), then drawn onto a canvas of the op's own. These are the
 * shared pieces: an avatar cut to a disc, and an encode ladder for frames the op draws itself
 * (there is no source size to follow, so it redraws at a smaller scale instead of re-decoding).
 */

/** What a two-image op renders: the GIF, the ladder step that produced it, and its size. */
export interface DrawnResult {
  gif: Buffer;
  width: number;
  pages: number;
  /** index of the ladder step that produced the result */
  step: number;
}

/** A rung of the drawn ladder: the scale to draw at, encoder knobs, and whether to drop frames. */
export interface DrawnStep {
  scale: number;
  tuning?: GifTuning;
  halve?: boolean;
}

/** Retry rungs drop dithering and reuse unchanged pixels, as the main ladder's do. */
const squeezed: GifTuning = { dither: 0, interFrameMaxError: 32, effort: 4 };

/** Full size first, then cheaper encodes, then a smaller drawing, then half the frames. */
export const drawnLadder: readonly DrawnStep[] = [
  { scale: 1 },
  { scale: 1, tuning: squeezed },
  { scale: 0.75, tuning: squeezed },
  { scale: 0.75, tuning: squeezed, halve: true },
];

/**
 * Draws at each rung's scale (only when it changes) and encodes until the GIF fits `maxBytes`.
 * Throws `outputTooBig` when no rung fits. Each encode stops at the job's `deadline`
 * (`performance.now()` ms), and frames over the encode budget (`limits.encodePixels`, which the
 * drawn ops stay well under) are sampled down evenly first.
 */
export async function encodeDrawn(
  draw: (scale: number) => Promise<Frames>,
  options: {
    maxBytes?: number;
    signal?: AbortSignal;
    deadline?: number;
    steps?: readonly DrawnStep[];
  } = {},
): Promise<DrawnResult> {
  const { signal, deadline } = options;
  const maxBytes = options.maxBytes ?? limits.outputBytes;
  let frames: Frames | undefined;
  let drawnScale = 0;
  for (const [step, rung] of (options.steps ?? drawnLadder).entries()) {
    signal?.throwIfAborted();
    if (frames === undefined || rung.scale !== drawnScale) {
      frames = undefined;
      frames = await draw(rung.scale);
      drawnScale = rung.scale;
    }
    signal?.throwIfAborted();
    const halved = rung.halve ? halveFrames(frames) : frames;
    const current = sampleFrames(halved, budgetFrames(halved.width * halved.pageHeight));
    const gif = await encodeGif(current, rung.tuning, timeLeft(deadline));
    if (gif.length <= maxBytes) return { gif, width: current.width, pages: current.pages, step };
  }
  signal?.throwIfAborted();
  throw new ImagingError(messages.outputTooBig);
}

/** An antialiased white disc of `size`, for cutting an image to a circle (`dest-in`). */
function discMask(size: number): Buffer {
  const r = size / 2;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${r}" cy="${r}" r="${r}" fill="#fff"/></svg>`,
  );
}

/** The stand-in for a missing or broken avatar: a soft grey disc with a simple head and shoulders. */
function placeholderSvg(size: number): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <rect width="100" height="100" fill="#5b6270"/>
  <circle cx="50" cy="40" r="17" fill="#8a919e"/>
  <ellipse cx="50" cy="92" rx="32" ry="26" fill="#8a919e"/>
</svg>`,
  );
}

/**
 * The first frame of an avatar (an animated one plays still), cropped to its centre and cut to a
 * `size` disc as straight-alpha RGBA. A missing or undecodable image draws the placeholder.
 */
export async function avatarDisc(input: Buffer | null, size: number): Promise<Raster> {
  const cut = async (source: Buffer) => {
    const { data, info } = await sharp(source, {
      limitInputPixels: limits.maxSourceSide ** 2,
      pages: 1,
    })
      .timeout({ seconds: limits.jobTimeoutMs / 1000 })
      .resize(size, size, { fit: 'cover' })
      .ensureAlpha()
      .composite([{ input: discMask(size), blend: 'dest-in' }])
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  };
  if (input) {
    try {
      return await cut(input);
    } catch {
      // fall through to the placeholder
    }
  }
  return cut(placeholderSvg(size));
}
