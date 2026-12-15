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
 * The longest frame delay sharp takes, in whole centiseconds (ms). Merged delays (halved frames,
 * sampled pages) can add up past it; a longer frame is held this long instead.
 */
export const maxGifDelayMs = 65_530;

/**
 * The shortest delay a GIF can carry and play at: browsers and Discord play 10 ms or less (one
 * centisecond, or none) at 100 ms.
 */
export const minGifDelayMs = 20;

/**
 * Delays as a GIF stores them: whole centiseconds, at least `minGifDelayMs` (an 11-14 ms frame
 * rounded to 10 would play ten times slower) and at most `maxGifDelayMs`. What each frame gains or
 * loses, to the rounding or to the minimum, is carried into the next, so the animation keeps its
 * length as far as later frames can make up for it. A frame gives back at most half its own delay
 * and the rest of a debt is dropped, so a run of frames under the minimum (which plays slower)
 * never eats into a later hold: what is carried stays within 20 ms. Past the maximum a frame is
 * only cut short: the rest is not added to the next.
 */
export function gifDelays(delays: readonly number[]): number[] {
  let carry = 0;
  return delays.map((ms) => {
    const wanted = Math.max(ms + carry, ms / 2);
    const rounded = Math.round(wanted / 10) * 10;
    const stored = Math.min(maxGifDelayMs, Math.max(minGifDelayMs, rounded));
    carry = Math.min(wanted, maxGifDelayMs) - stored;
    return stored;
  });
}

/**
 * libvips's timeout for `ms`: whole seconds, from 1 (0 would mean none) to an hour; a time that is
 * not a number (a deadline of `NaN` or infinity) gets the job's timeout.
 */
export function timeoutSeconds(ms: number): number {
  const time = Number.isFinite(ms) ? ms : limits.jobTimeoutMs;
  return Math.min(3600, Math.max(1, Math.ceil(time / 1000)));
}

/** The time left before a job's `deadline` (`performance.now()` ms), for `encodeGif`; none without. */
export function timeLeft(deadline: number | undefined): number | undefined {
  return deadline === undefined ? undefined : deadline - performance.now();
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
        ...(frames.pages > 1 ? { delay: gifDelays(frames.delay) } : {}),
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
