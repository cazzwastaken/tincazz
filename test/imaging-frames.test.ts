import * as fc from 'fast-check';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  decodeFrames,
  encodeGif,
  type Frames,
  fromSharp,
  gifDelays,
  halveFrames,
  ImagingError,
  maxGifDelayMs,
  messages,
  minGifDelayMs,
  sampleGroups,
  sniffImage,
  toSharp,
} from '../src/features/imaging/index.js';
import { frameColor, pixelAt } from './support/images.js';

/** A raw strip whose frame `i` is filled with `frameColor(i)`. */
function strip(width: number, pageHeight: number, delay: number[], loop = 0): Frames {
  const pages = delay.length;
  const frameBytes = width * pageHeight * 4;
  const data = Buffer.alloc(frameBytes * pages);
  for (let page = 0; page < pages; page++) {
    const [r, g, b] = frameColor(page);
    for (let offset = page * frameBytes; offset < (page + 1) * frameBytes; offset += 4) {
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 255;
    }
  }
  return { data, width, pageHeight, pages, delay, loop };
}

describe('sampleGroups', () => {
  it('keeps every page as its own group under the cap', () => {
    expect(sampleGroups(10, 100)).toEqual(Array.from({ length: 10 }, (_, i) => [i]));
  });

  it('merges consecutive pages evenly over the cap', () => {
    const groups = sampleGroups(250, 100);
    expect(groups).toHaveLength(100);
    expect(groups.flat()).toEqual(Array.from({ length: 250 }, (_, i) => i));
    const sizes = groups.map((group) => group.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  });
});

describe('halveFrames', () => {
  it('keeps the first frame of each pair and sums the pair delays', () => {
    const halved = halveFrames(strip(4, 3, [10, 20, 30, 40, 50], 2));
    expect(halved.pages).toBe(3);
    expect(halved.delay).toEqual([30, 70, 50]);
    expect(halved.loop).toBe(2);
    expect(halved.width).toBe(4);
    expect(halved.pageHeight).toBe(3);
    expect(halved.data.length).toBe(4 * 3 * 4 * 3);
    expect(pixelAt(halved, 0)).toEqual(frameColor(0));
    expect(pixelAt(halved, 1, 3, 2)).toEqual(frameColor(2));
    expect(pixelAt(halved, 2)).toEqual(frameColor(4));
  });

  it('still ends an animation that stops on its last frame', () => {
    const once = halveFrames(strip(4, 3, [10, 20, 30, 40], 1));
    expect(once.delay).toEqual([30, 70]);
    expect(pixelAt(once, 0)).toEqual(frameColor(0));
    expect(pixelAt(once, 1)).toEqual(frameColor(3));
    // a looping one keeps the first of every pair
    expect(pixelAt(halveFrames(strip(4, 3, [10, 20, 30, 40], 0)), 1)).toEqual(frameColor(2));
  });

  it('leaves a single frame alone', () => {
    const one = strip(2, 2, [0]);
    expect(halveFrames(one)).toEqual(one);
  });
});

describe('toSharp and fromSharp', () => {
  it('round trips a strip through sharp, keeping delay and loop', async () => {
    const frames = strip(5, 4, [40, 60, 80], 3);
    const back = await fromSharp(toSharp(frames), frames);
    expect(back).toEqual(frames);
  });

  it('adds an alpha channel to a 3-channel image', async () => {
    const img = sharp({ create: { width: 3, height: 6, channels: 3, background: '#ff0000' } });
    const frames = await fromSharp(img, { delay: [10, 20], loop: 0 });
    expect(frames).toMatchObject({ width: 3, pageHeight: 3, pages: 2, delay: [10, 20] });
    expect(frames.data.length).toBe(3 * 6 * 4);
  });
});

describe('encodeGif', () => {
  it('round trips pages, delays and loop through decodeFrames', async () => {
    const frames = strip(256, 32, [40, 67, 120, 24], 3);
    const gif = await encodeGif(frames);
    expect(sniffImage(gif)).toBe('gif');
    const back = await decodeFrames(gif, { maxWidth: 512 });
    expect(back.pages).toBe(4);
    expect(back.delay).toEqual([40, 70, 120, 20]);
    expect(back.loop).toBe(3);
    for (let page = 0; page < 4; page++) expect(pixelAt(back, page)).toEqual(frameColor(page));
  });

  it('encodes a single static frame as a valid GIF', async () => {
    const gif = await encodeGif(strip(256, 20, [0]));
    expect(sniffImage(gif)).toBe('gif');
    const back = await decodeFrames(gif, { maxWidth: 512 });
    expect(back.pages).toBe(1);
  });

  it('holds a frame longer than the format allows for the longest delay instead of failing', async () => {
    // sampling or halving can merge delays past the longest delay sharp takes
    const frames = strip(16, 8, [70_000, maxGifDelayMs + 1, 40]);
    const gif = await encodeGif(frames);
    const back = await decodeFrames(gif, { maxWidth: 512 });
    expect(back.pages).toBe(3);
    expect(back.delay).toEqual([maxGifDelayMs, maxGifDelayMs, 40]);
  });

  it('writes delays in whole centiseconds a browser plays, keeping the length', async () => {
    // 12 ms rounds to one centisecond, which browsers play at 100 ms
    expect(gifDelays([12, 12, 12])).toEqual([20, 20, 20]);
    expect(gifDelays([0, 5, 10])).toEqual([20, 20, 20]);
    // each rounding is carried into the next frame
    expect(gifDelays([25, 25, 25, 25])).toEqual([30, 20, 30, 20]);
    expect(gifDelays([33, 33, 34])).toEqual([30, 40, 30]);
    // so is what a short frame gains to the minimum: the next frames give it back
    expect(gifDelays([14, 100])).toEqual([20, 90]);
    expect(gifDelays([16, 17, 16, 17, 200])).toEqual([20, 20, 20, 20, 190]);
    // a frame past the longest delay is cut short, not carried into the next
    expect(gifDelays([70_000, 40])).toEqual([maxGifDelayMs, 40]);
    const back = await decodeFrames(await encodeGif(strip(16, 8, [12, 12, 33, 33, 34])), {
      maxWidth: 512,
    });
    expect(back.delay).toEqual([20, 20, 20, 30, 40]);
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 20, max: 60_000 }), { maxLength: 50 }), (delays) => {
        const out = gifDelays(delays);
        expect(out.every((d) => d % 10 === 0 && d >= minGifDelayMs)).toBe(true);
        // the whole loop is off by less than half a centisecond
        expect(Math.abs(sum(out) - sum(delays))).toBeLessThanOrEqual(5);
      }),
    );
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 60_000 }), { maxLength: 50 }),
        fc.integer({ min: 40, max: 60_000 }),
        (frames, hold) => {
          // any frames, short ones included, then a hold: it gives back at most 20 ms of debt
          const delays = [...frames, hold];
          const out = gifDelays(delays);
          expect(out.every((d) => d % 10 === 0 && d >= minGifDelayMs)).toBe(true);
          out.forEach((d, i) => {
            expect(d).toBeGreaterThanOrEqual(Math.min(maxGifDelayMs, (delays[i] ?? 0) / 2) - 5);
          });
          expect(out.at(-1)).toBeGreaterThanOrEqual(hold - 25);
          expect(out.at(-1)).toBeLessThanOrEqual(Math.min(maxGifDelayMs, hold + 10));
        },
      ),
    );
  });

  it('never lets a run of frames under the minimum eat a later hold', () => {
    // 29 frames of 16 ms (60 fps) then a one second pause: the pause keeps its second
    expect(gifDelays([...Array(29).fill(16), 1000]).at(-1)).toBe(990);
    expect(gifDelays([...Array(50).fill(10), 2000]).at(-1)).toBe(1990);
    // a frame gives back at most half of its own delay
    expect(gifDelays([10, 10, 10, 10, 10, 30])).toEqual([20, 20, 20, 20, 20, 20]);
  });

  it('accepts encoder tuning', async () => {
    const frames = strip(256, 32, [40, 40]);
    const gif = await encodeGif(frames, { interFrameMaxError: 32, dither: 0 });
    expect(sniffImage(gif)).toBe('gif');
  });

  it('maps a frame too large for the GIF format to tooManyPixels', async () => {
    // GIF sides are 16 bit: a 1 x 70000 frame is cheap to build but cannot be encoded
    const frames: Frames = {
      data: Buffer.alloc(70_000 * 4, 255),
      width: 1,
      pageHeight: 70_000,
      pages: 1,
      delay: [0],
      loop: 0,
    };
    await expect(encodeGif(frames)).rejects.toThrow(new ImagingError(messages.tooManyPixels));
  });
});
