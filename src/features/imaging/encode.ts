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

/** libvips's timeout for `ms`: whole seconds, from 1 (0 would mean none) to an hour. */
export function timeoutSeconds(ms: number): number {
  return Math.min(3600, Math.max(1, Math.ceil(ms / 1000)));
}

/**
 * Encode the strip as a GIF, keeping delays and loop. A single static frame carries no delay. A
 * frame over the GIF format's 16 bit sides is reported as too many pixels. libvips stops after
 * `timeoutMs` (the job's time left, so a job that timed out frees its core soon after).
 */
export async function encodeGif(
  frames: Frames,
  tuning: GifTuning = {},
  timeoutMs: number = limits.jobTimeoutMs,
): Promise<Buffer> {
  try {
    return await toSharp(frames)
      .gif({
        loop: frames.loop,
        ...(frames.pages > 1 ? { delay: frames.delay.map((d) => Math.min(d, maxGifDelayMs)) } : {}),
        effort: gifEffort,
        ...tuning,
      })
      .timeout({ seconds: timeoutSeconds(timeoutMs) })
      .toBuffer();
  } catch (error) {
    if (error instanceof Error && error.message.includes('too large for the GIF format')) {
      throw new ImagingError(messages.tooManyPixels);
    }
    throw error;
  }
}
