import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';
import { type Frames, toSharp } from './frames.js';

/** Encoder knobs the size ladder turns to make the output smaller. */
export interface GifTuning {
  interFrameMaxError?: number;
  dither?: number;
  effort?: number;
}

/**
 * libvips's GIF `effort` (1-10; libimagequant's speed is 11 minus it). Its default, 7, spends 2-5
 * times the CPU of 4 on animations (a 100-frame 512 px deepfry: 71 s against 14 s, far over the
 * job timeout) for files 5-14% smaller that look the same. Below 4 saves little more and makes
 * animations bigger.
 */
const gifEffort = 4;

/**
 * The longest frame delay sharp takes, in ms. Merged delays (a stride, halved frames, sampled
 * pages) can add up past it; a longer frame is held this long instead.
 */
export const maxGifDelayMs = 65_535;

/**
 * Encode the strip as a GIF, keeping delays and loop. A single static frame carries no delay. A
 * frame over the GIF format's 16 bit sides is reported as too many pixels.
 */
export async function encodeGif(frames: Frames, tuning: GifTuning = {}): Promise<Buffer> {
  try {
    return await toSharp(frames)
      .gif({
        loop: frames.loop,
        ...(frames.pages > 1 ? { delay: frames.delay.map((d) => Math.min(d, maxGifDelayMs)) } : {}),
        effort: gifEffort,
        ...tuning,
      })
      .timeout({ seconds: limits.jobTimeoutMs / 1000 })
      .toBuffer();
  } catch (error) {
    if (error instanceof Error && error.message.includes('too large for the GIF format')) {
      throw new ImagingError(messages.tooManyPixels);
    }
    throw error;
  }
}
