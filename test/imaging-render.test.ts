import * as fc from 'fast-check';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  applyCaption,
  applyOperation,
  budgetFrames,
  buildRung,
  decodeFrames,
  type EffectName,
  effectNames,
  encodeGif,
  type Frames,
  frameWise,
  fullBudget,
  halveFrames,
  type ImageOperation,
  ImagingError,
  limits,
  messages,
  parsePipeChain,
  pipeBudgetFrames,
  predictRungBytes,
  predictRungMs,
  renderImage,
  renderRung,
  rungOutOfTime,
  rungOutputWidth,
  rungPredictedOver,
  sampleFrames,
  samplePlan,
  sniffImage,
  timeoutSeconds,
} from '../src/features/imaging/index.js';
import { frameColor, makeGif, makePng, pixelAt } from './support/images.js';

const bubble: ImageOperation = { kind: 'bubble', style: 'white', tail: 'left' };
const caption: ImageOperation = { kind: 'caption', text: 'hello there' };

/** A pipe of effects written as a player would (`deepfry > swirl 5`). */
function pipe(text: string): ImageOperation {
  const parsed = parsePipeChain(text);
  if ('error' in parsed) throw new Error(parsed.error);
  return { kind: 'pipe', steps: parsed.steps };
}

/** An op's name in a test title: the effect, the pipe as written, or the kind. */
function opName(op: ImageOperation): string {
  if (op.kind === 'effect') return op.effect;
  if (op.kind === 'pipe') return op.steps.map((step) => step.effect).join(' > ');
  return op.kind;
}

/** Deterministic noisy GIF: a seeded generator fills every frame with fresh random blocks of a few colours. */
async function noisyGif(width: number, height: number, frames: number): Promise<Buffer> {
  let seed = 12345;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const data = Buffer.alloc(width * height * frames * 4);
  // Random 4x4 blocks over 64 colours, fresh every frame: big output, yet quantisable quickly.
  const block = 4;
  for (let page = 0; page < frames; page++) {
    for (let by = 0; by < height; by += block) {
      for (let bx = 0; bx < width; bx += block) {
        const r = next();
        for (let y = by; y < Math.min(by + block, height); y++) {
          for (let x = bx; x < Math.min(bx + block, width); x++) {
            const o = ((page * height + y) * width + x) * 4;
            data[o] = (r & 3) * 85;
            data[o + 1] = ((r >>> 8) & 3) * 85;
            data[o + 2] = ((r >>> 16) & 3) * 85;
            data[o + 3] = 255;
          }
        }
      }
    }
  }
  return sharp(data, { raw: { width, height: height * frames, channels: 4, pageHeight: height } })
    .gif({ delay: Array.from({ length: frames }, () => 40), loop: 0, effort: 1 })
    .toBuffer();
}

describe('renderImage', () => {
  it('renders a small gif at step 0 as a gif', async () => {
    const input = await makeGif({ width: 100, height: 80, frames: 3, delay: 40, loop: 0 });
    const result = await renderImage(input, bubble);
    expect(result.step).toBe(0);
    expect(sniffImage(result.gif)).toBe('gif');
    expect(result.pages).toBe(3);
    expect(result.width).toBeGreaterThanOrEqual(256);
  });

  it('steps down the ladder when the output is over maxBytes', async () => {
    const input = await noisyGif(600, 400, 5);
    const first = await renderImage(input, bubble);
    expect(first.step).toBe(0);
    const maxBytes = first.gif.length - 1;
    const result = await renderImage(input, bubble, { maxBytes });
    expect(result.step).toBeGreaterThan(0);
    expect(result.gif.length).toBeLessThanOrEqual(maxBytes);
  }, 60_000);

  it('skips a rung predicted to stay over the limit and encodes at effort 4', async () => {
    const input = await noisyGif(600, 400, 5);
    const first = await renderImage(input, bubble);
    expect(first).toMatchObject({ step: 0, width: 512 });
    // step 1 (same width) predicts 0.9 x size, still over; step 2 at 384 predicts about half
    const maxBytes = Math.floor(first.gif.length * 0.8);
    const gif = vi.spyOn(Object.getPrototypeOf(sharp()), 'gif');
    try {
      const result = await renderImage(input, bubble, { maxBytes });
      expect(result).toMatchObject({ step: 2, width: 384 });
      expect(result.gif.length).toBeLessThanOrEqual(maxBytes);
      const efforts = gif.mock.calls.map(([options]) => (options as { effort?: number }).effort);
      expect(efforts).toEqual([4, 4]);
    } finally {
      gif.mockRestore();
    }
  }, 60_000);

  it.each([
    // A portrait narrower than the rung turns on its side as wide as each rung allows.
    ['rotate', { kind: 'integer' as const, amount: 90 }, [380, 760], 512, 384],
    ['squish', undefined, [600, 900], 256, 192],
    ['tile', undefined, [600, 900], 510, 384],
  ] as const)(
    '%s steps down to a narrower rung as predicted',
    async (effect, value, [width, height], full, smaller) => {
      const input = await noisyGif(width, height, 1);
      const op: ImageOperation = { kind: 'effect', effect, value };
      const first = await renderImage(input, op);
      expect(first).toMatchObject({ step: 0, width: full });
      // Step 1 (same width) predicts 0.9 x size, still over; step 2 at the 384 rung fits.
      const maxBytes = Math.floor(first.gif.length * 0.8);
      const result = await renderImage(input, op, { maxBytes });
      expect(result).toMatchObject({ step: 2, width: smaller });
      expect(result.gif.length).toBeLessThanOrEqual(maxBytes);
      // The ladder's width prediction is never above the real width (it would skip a rung that fits).
      const measured = { bytes: first.gif.length, width: first.width };
      expect(rungOutputWidth(384, measured, 512, true)).toBeLessThanOrEqual(result.width);
    },
    60_000,
  );

  it('rejects with outputTooBig when no step fits', async () => {
    const input = await makeGif({ width: 100, height: 80, frames: 3, delay: 40, loop: 0 });
    const error = await renderImage(input, bubble, { maxBytes: 100 }).catch((e) => e);
    expect(error).toBeInstanceOf(ImagingError);
    expect(error.message).toBe(messages.outputTooBig);
  });

  it('makes a caption taller than a bubble for the same input', async () => {
    const input = await makePng({ width: 300, height: 200 });
    const a = await renderImage(input, bubble);
    const b = await renderImage(input, caption);
    const heightOf = async (gif: Buffer) => (await sharp(gif).metadata()).height ?? 0;
    expect(await heightOf(b.gif)).toBeGreaterThan(await heightOf(a.gif));
  });

  it('reaches the last step for a narrow source and keeps ladder numbering', async () => {
    const input = await makeGif({ width: 100, height: 80, frames: 4, delay: 40, loop: 0 });
    const full = await renderImage(input, bubble);
    // steps 1 to 3 are predicted to stay over (and 384 and 256 repeat the 256 wide encode of a
    // narrow source), halving is predicted to fit
    const decoded = await decodeFrames(input, { maxWidth: 256 });
    const { applyBubble } = await import('../src/features/imaging/index.js');
    const processed = await applyBubble(decoded, { style: 'white', tail: 'left' });
    const halved = await encodeGif(halveFrames(processed), {
      dither: 0,
      interFrameMaxError: 32,
      effort: 4,
    });
    expect(halved.length).toBeLessThan(full.gif.length);
    const result = await renderImage(input, bubble, { maxBytes: halved.length });
    expect(result.step).toBe(4);
    expect(result.width).toBe(256);
    expect(result.pages).toBe(2);
  });

  it('rejects without encoding when the signal is already aborted', async () => {
    const input = await makeGif({ width: 100, height: 80, frames: 3, delay: 40, loop: 0 });
    const gif = vi.spyOn(Object.getPrototypeOf(sharp()), 'gif');
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(renderImage(input, bubble, { signal: controller.signal })).rejects.toBe(
        controller.signal.reason,
      );
      expect(gif).not.toHaveBeenCalled();
    } finally {
      gif.mockRestore();
    }
  });

  it('stops the ladder when aborted after step 0', async () => {
    const input = await makeGif({ width: 100, height: 80, frames: 4, delay: 40, loop: 0 });
    const controller = new AbortController();
    const proto = Object.getPrototypeOf(sharp());
    const original = proto.gif;
    const gif = vi.spyOn(proto, 'gif').mockImplementation(function (this: unknown, ...args) {
      controller.abort();
      return original.apply(this, args);
    });
    try {
      await expect(
        renderImage(input, bubble, { maxBytes: 100, signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(gif).toHaveBeenCalledTimes(1);
    } finally {
      gif.mockRestore();
    }
  });
});

describe('rung prediction', () => {
  const measured = { bytes: 20_000_000, width: 512 };

  it('scales the measured size by the width squared and halves for half the frames', () => {
    expect(predictRungBytes(measured, { width: 512 })).toBe(20_000_000);
    expect(predictRungBytes(measured, { width: 384 })).toBe(11_250_000);
    expect(predictRungBytes(measured, { width: 256 })).toBe(5_000_000);
    expect(predictRungBytes(measured, { width: 256, halve: true })).toBe(2_500_000);
  });

  it('skips a rung only when 0.9 of its prediction is still over the limit', () => {
    const max = 10 * 1024 ** 2;
    expect(rungPredictedOver(measured, { width: 512 }, max)).toBe(true);
    expect(rungPredictedOver(measured, { width: 384 }, max)).toBe(false);
    // 0.9 x 11.25 MB = 10.125 MB: over a 10 MB limit, not over 10.2 MB
    expect(rungPredictedOver(measured, { width: 384 }, 10_000_000)).toBe(true);
    expect(rungPredictedOver(measured, { width: 384 }, 10_200_000)).toBe(false);
    expect(rungPredictedOver({ bytes: 11_000_000, width: 512 }, { width: 512 }, 10_000_000)).toBe(
      false,
    );
  });
});

describe('time-aware ladder', () => {
  it('stops an encode at the time left, in whole seconds libvips takes', () => {
    expect(timeoutSeconds(20_000)).toBe(20);
    expect(timeoutSeconds(1_200)).toBe(2);
    expect(timeoutSeconds(0)).toBe(1);
    expect(timeoutSeconds(-5_000)).toBe(1);
    expect(timeoutSeconds(1e9)).toBe(3600);
    // a deadline that is not a number gets the job's timeout, never NaN (sharp would throw)
    const job = limits.jobTimeoutMs / 1000;
    expect(timeoutSeconds(Number.NaN)).toBe(job);
    expect(timeoutSeconds(Number.POSITIVE_INFINITY)).toBe(job);
    expect(timeoutSeconds(Number.NEGATIVE_INFINITY)).toBe(job);
  });

  it('encodes with a deadline that is not a number', async () => {
    const input = await makeGif({ width: 64, height: 64, frames: 3, delay: 100, loop: 0 });
    const result = await renderImage(input, { kind: 'gif' }, { deadline: Number.NaN });
    expect(result.pages).toBe(3);
  });

  it('predicts a rung from the last one: by width squared, a rebuild only for a new width', () => {
    const cost = { buildMs: 2000, encodeMs: 4000, width: 512 };
    expect(predictRungMs(cost, { width: 512, rebuild: false })).toBe(4000);
    expect(predictRungMs(cost, { width: 256, rebuild: true })).toBe(500 + 1000);
    expect(predictRungMs(cost, { width: 256, halve: true, rebuild: true })).toBe(500 + 500);
  });

  it('tries a retry rung only when it and the last rung fit, a re-encode only in the first half', async () => {
    const times = { start: 0, deadline: 20_000, end: 1000 };
    // a narrower rung after a 9 s first try: 9 + 1.5 x (5 + 1) = 18 s, it fits
    expect(rungOutOfTime({ ...times, now: 9000, next: 5000 })).toBe(false);
    expect(rungOutOfTime({ ...times, now: 9000, next: 7000 })).toBe(true);
    // the same rung as a squeezed re-encode would end at 16.5 s: past halfway
    expect(rungOutOfTime({ ...times, now: 9000, next: 5000, reencode: true })).toBe(true);
    // a 4 s re-encode after a 3 s first try ends at 9 s
    expect(rungOutOfTime({ ...times, now: 3000, next: 4000, reencode: true })).toBe(false);
    // the halfway point is of the time the render had
    expect(rungOutOfTime({ ...times, start: 4000, now: 6000, next: 4000, reencode: true })).toBe(
      false,
    );
    // and the last rung must still fit after it
    expect(rungOutOfTime({ now: 0, start: 0, deadline: 6000, next: 2000, end: 3000 })).toBe(true);
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 0, max: 5000 }),
        fc.boolean(),
        (now, next, end, reencode) => {
          const out = rungOutOfTime({ now, start: 0, deadline: 20_000, next, end, reencode });
          // tried only when it and the last rung end in time, at 1.5 times their prediction
          if (!out) expect(now + 1.5 * (next + end)).toBeLessThanOrEqual(20_000);
          if (!reencode) expect(out).toBe(now + 1.5 * (next + end) > 20_000);
        },
      ),
    );
  });

  // Every call of the clock moves it a second: the first rung "takes" 1 s to build and 1 s to
  // encode, and the ladder then sees the time of its later calls.
  const ticking = () => {
    let t = 0;
    return () => {
      t += 1000;
      return t;
    };
  };

  it('skips to the last rung when the others would leave it no time, and always tries the first', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 8, delay: 100, loop: 0 });
    const op: ImageOperation = { kind: 'effect', effect: 'deepfry' };
    const first = await renderImage(input, op);
    expect(first.step).toBe(0);
    // Just under the first encode: the next rungs are predicted to fit.
    const maxBytes = Math.floor(first.gif.length * 0.95);
    const untimed = await renderImage(input, op, { maxBytes });
    expect(untimed.step).toBeLessThan(4);
    // A far deadline changes nothing...
    const far = await renderImage(input, op, { maxBytes, deadline: 1e9, now: ticking() });
    expect(far.step).toBe(untimed.step);
    expect(far.gif.equals(untimed.gif)).toBe(true);
    // ...a near one goes from the first rung straight to the last.
    const near = await renderImage(input, op, { maxBytes, deadline: 6000, now: ticking() });
    expect(near.step).toBe(4);
    // Time enough for the squeezed re-encode, but not within the first half: 384 px instead.
    const half = await renderImage(input, op, { maxBytes, deadline: 12_000, now: ticking() });
    expect(half.step).toBe(2);
    const past = await renderImage(input, op, { maxBytes, deadline: 0, now: ticking() });
    expect(past.step).toBe(4);
  }, 60_000);

  it('counts no second build for the last rung after one of its own width', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 8, delay: 100, loop: 0 });
    const op: ImageOperation = { kind: 'effect', effect: 'deepfry' };
    const first = await renderImage(input, op);
    // Only 256 px is predicted to fit: steps 1 and 2 are skipped on bytes alone.
    const maxBytes = Math.floor(first.gif.length * 0.48);
    expect((await renderImage(input, op, { maxBytes })).step).toBe(3);
    // The clock reads 6 s at step 3: its 0.5 s and the last rung's 0.125 s encode (not 0.375 s
    // with a build) fit by 7.1 s at 1.5 times.
    const timed = await renderImage(input, op, { maxBytes, deadline: 7100, now: ticking() });
    expect(timed.step).toBe(3);
  }, 60_000);
});

describe('encode budget', () => {
  const budget = limits.encodePixels;

  it('keeps every frame that fits the budget, at least one, at most the budget frames', async () => {
    expect(budgetFrames(256 * 256)).toBe(limits.maxFrames);
    // 100 x 512 x 512 is 26 million pixels: 30 frames fit
    expect(budgetFrames(512 * 512)).toBe(Math.floor(budget / (512 * 512)));
    expect(budgetFrames(budget * 4)).toBe(1);
    expect(budgetFrames(256 * 256, { frames: 12 })).toBe(12);
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2048 * 2048 }),
        fc.integer({ min: 1, max: limits.maxFrames }),
        (pagePixels, frames) => {
          const fit = budgetFrames(pagePixels, { frames });
          expect(fit).toBeGreaterThanOrEqual(1);
          expect(fit).toBeLessThanOrEqual(frames);
          if (fit > 1) expect(fit * pagePixels).toBeLessThanOrEqual(budget);
          if (fit < frames) expect((fit + 1) * pagePixels).toBeGreaterThan(budget);
        },
      ),
    );
  });

  it('samples frames in even groups, each lasting its group, keeping the play time', async () => {
    const pages = 10;
    const bytes = 4;
    const data = Buffer.alloc(pages * bytes);
    for (let page = 0; page < pages; page++) data.fill(page, page * bytes, (page + 1) * bytes);
    const frames: Frames = {
      data,
      width: 1,
      pageHeight: 1,
      pages,
      delay: Array.from({ length: pages }, (_, i) => 20 + i),
      loop: 0,
    };
    expect(sampleFrames(frames, 10)).toBe(frames);
    const kept = sampleFrames(frames, 4);
    expect(kept.pages).toBe(4);
    // groups of 2, 3, 2, 3: no short tail
    expect([...kept.data].filter((_, i) => i % bytes === 0)).toEqual([0, 2, 5, 7]);
    expect(kept.delay).toEqual([20 + 21, 22 + 23 + 24, 25 + 26, 27 + 28 + 29]);
    // an animation that stops still ends on its last frame
    const once = sampleFrames({ ...frames, loop: 1 }, 4);
    expect([...once.data].filter((_, i) => i % bytes === 0)).toEqual([0, 2, 5, 9]);
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 0, max: 3 }),
        (total, count, loop) => {
          const delay = Array.from({ length: total }, (_, i) => 10 + (i % 7) * 10);
          const plan = samplePlan({ pages: total, delay, loop }, count);
          expect(plan.source).toHaveLength(Math.min(total, count));
          expect(plan.delay.reduce((a, b) => a + b, 0)).toBe(delay.reduce((a, b) => a + b, 0));
          // the first page starts it, unless one frame stands for an animation that stops
          if (plan.source.length > 1 || loop === 0) expect(plan.source[0]).toBe(0);
          if (loop !== 0) expect(plan.source.at(-1)).toBe(total - 1);
          // increasing, and each frame shows a page of its own group
          for (let i = 1; i < plan.source.length; i++) {
            expect(plan.source[i]).toBeGreaterThan(plan.source[i - 1] ?? -1);
          }
        },
      ),
    );
  });

  it('ends a frozen animation over the budget on its last frame', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 100, delay: 40, loop: 0 });
    const frozen = await renderImage(input, { kind: 'effect', effect: 'freeze' });
    expect(frozen.pages).toBeLessThan(100);
    const back = await decodeFrames(frozen.gif, { maxWidth: 512 });
    expect(pixelAt(back, back.pages - 1)).toEqual(frameColor(99));
    expect(pixelAt(back, 0)).toEqual(frameColor(0));
  }, 60_000);

  it('encodes a long animation within the budget, playing as long', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 100, delay: 40, loop: 0 });
    const result = await renderImage(input, { kind: 'gif' });
    const fit = budgetFrames(512 * 512);
    expect(fit).toBeLessThan(100);
    expect(result).toMatchObject({ step: 0, width: 512, pages: fit });
    const meta = await sharp(result.gif, { animated: true }).metadata();
    expect(meta.pages).toBe(result.pages);
    expect((meta.delay ?? []).reduce((sum, d) => sum + d, 0)).toBe(100 * 40);
  }, 60_000);

  it('plays a long boomerang both ways in the frames the encode keeps, turning on the end', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 100, delay: 40, loop: 0 });
    const result = await renderImage(input, { kind: 'effect', effect: 'boomerang' });
    expect(result.pages).toBe(budgetFrames(512 * 512));
    const back = await decodeFrames(result.gif, { maxWidth: 512 });
    expect(pixelAt(back, 0)).toEqual(frameColor(0));
    expect(pixelAt(back, 15)).toEqual(frameColor(99));
    expect(pixelAt(back, 16)).toEqual(pixelAt(back, 14));
    expect(back.delay.slice(0, 16).reduce((a, b) => a + b, 0)).toBe(100 * 40);
  }, 60_000);

  it('keeps the first rung frame count down the ladder', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 100, delay: 40, loop: 0 });
    const first = await renderImage(input, { kind: 'gif' });
    // too big for 512 px: a narrower rung keeps the same frames, it does not add them back
    const result = await renderImage(input, { kind: 'gif' }, { maxBytes: first.gif.length - 1 });
    expect(result.step).toBeGreaterThan(0);
    expect(result.pages).toBe(first.pages);
  }, 60_000);
});

describe('moving effects on a tall still', () => {
  it('render only frames the encode budget keeps', async () => {
    // 500 x 1000: 16 frames fit limits.encodePixels, so rainbow's 24 become 16 and none is dropped.
    const input = await makePng({ width: 500, height: 1000 });
    const result = await renderImage(input, { kind: 'effect', effect: 'rainbow' });
    expect(result).toMatchObject({ step: 0, width: 500, pages: 16 });
  }, 60_000);

  it('warp a tall still in only the frames the encode budget keeps', async () => {
    // 512 x 2048: 7 frames fit, so a pose warp's 12 become 6 and wave's 12 become 7.
    const input = await makePng({ width: 512, height: 2048 });
    for (const [effect, pages] of [
      ['bulge', 6],
      ['magik', 6],
      ['wave', 7],
    ] as const) {
      const result = await renderImage(input, { kind: 'effect', effect });
      expect(result, effect).toMatchObject({ step: 0, width: 512, pages });
    }
  }, 60_000);
});

describe('moving effects on a short animation', () => {
  it.each(['zoom', 'shake', 'spin'] as const)(
    '%s shows every frame of a two-frame GIF, in turn',
    async (effect) => {
      // Red then blue, 512 x 1024: repeated past the budget, every other frame was dropped and
      // only red was left.
      const input = await makeGif({
        width: 512,
        height: 1024,
        frames: 2,
        delay: 100,
        loop: 0,
        colors: [
          [255, 0, 0],
          [0, 0, 255],
        ],
      });
      const result = await renderImage(input, { kind: 'effect', effect });
      const back = await decodeFrames(result.gif, { maxWidth: 512 });
      // shake wants 12 frames (6 plays), zoom and spin more (7 plays fit the budget)
      expect(back.pages).toBe(effect === 'shake' ? 12 : 14);
      const reds = Array.from({ length: back.pages }, (_, page) => {
        const [r = 0, , b = 0] = pixelAt(back, page, 256, 512);
        return r > b;
      });
      expect(reds).toEqual(reds.map((_, i) => i % 2 === 0));
    },
    60_000,
  );
});

describe('frame-wise ops', () => {
  /** A strip whose pixels all differ (odd sizes, so block and cell edges fall mid-page). */
  const strip = (pages: number, loop: number): Frames => {
    const width = 161;
    const pageHeight = 123;
    const data = Buffer.alloc(width * pageHeight * 4 * pages);
    for (let i = 0; i < data.length; i++) data[i] = (i * 37 + (i >> 9) * 11) % 256;
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return {
      data,
      width,
      pageHeight,
      pages,
      delay: Array.from({ length: pages }, (_, i) => 30 + i),
      loop,
    };
  };
  const ops: ImageOperation[] = [
    { kind: 'gif' },
    bubble,
    caption,
    { kind: 'meme', top: 'top', bottom: 'bottom' },
    { kind: 'motivate', top: 'TITLE', bottom: 'under it' },
    ...effectNames
      .filter((effect) => frameWise({ kind: 'effect', effect }))
      .map((effect): ImageOperation => ({ kind: 'effect', effect })),
    // Pipes of frame-wise effects, one of them changing the page size on the way.
    pipe('deepfry > swirl 5 > circle'),
    pipe('tile 4 > hflip > tint blue'),
    pipe('squish > invert > pixelate 8'),
    // Five steps: the pipe keeps fewer frames than one effect would (`pipeBudgetFrames`).
    pipe('deepfry > invert > hflip > tint blue > swirl 5'),
  ];

  it('lists the effects that move, retime or read one frame for all as not frame-wise', () => {
    const not: EffectName[] = [
      'spin',
      'shake',
      'zoom',
      'bounce',
      'slide',
      'fade',
      'glitch',
      'rainbow',
      'magik',
      'wave',
      'ripple',
      'rotate',
      'reverse',
      'speed',
      'slow',
      'freeze',
      'boomerang',
      'jumble',
      'uncaption',
      'boom',
    ];
    for (const effect of not) expect(frameWise({ kind: 'effect', effect })).toBe(false);
    for (const effect of not) expect(frameWise(pipe(`deepfry > ${effect} > invert`))).toBe(false);
    expect(frameWise(pipe('deepfry > invert'))).toBe(true);
    expect(frameWise({ kind: 'petpet' })).toBe(false);
    expect(frameWise({ kind: 'greentext', text: '>hi' })).toBe(false);
    expect(ops.length).toBeGreaterThan(22);
  });

  for (const op of ops) {
    it(`${opName(op)} gives the same bytes with frames dropped before it as after`, async () => {
      for (const loop of [0, 1]) {
        const frames = strip(7, loop);
        const before = await applyOperation(sampleFrames(frames, 3), op, 512);
        const after = sampleFrames(await applyOperation(frames, op, 512), 3);
        expect(before.pages).toBe(after.pages);
        expect(before.delay).toEqual(after.delay);
        expect(before.loop).toBe(after.loop);
        expect(before.data.equals(after.data)).toBe(true);
      }
    });
  }

  // 60 pages of 320 x 320, decoded at 512: past the size where the decode probes the op's output.
  let probed: Promise<Buffer> | undefined;
  const probedGif = () => {
    probed ??= makeGif({ width: 320, height: 320, frames: 60, delay: 40, loop: 0 });
    return probed;
  };
  it.each(ops.map((op) => [opName(op), op] as const))(
    '%s decodes exactly the frames its output fits',
    async (_name, op) => {
      const frames = await renderRung(await probedGif(), op, 512, fullBudget);
      const page = frames.width * frames.pageHeight;
      const fit =
        op.kind === 'pipe' ? pipeBudgetFrames(page, op.steps, fullBudget) : budgetFrames(page);
      expect(frames.pages).toBe(Math.min(60, fit));
    },
    60_000,
  );

  // Ops whose pages grow past what they decoded for: a greentext post around its thumbnail, a
  // frame turned to fill the rung. Each draws exactly the frames the GIF encodes.
  let wideGif: Promise<Buffer> | undefined;
  const gif512x280 = () => {
    wideGif ??= makeGif({ width: 512, height: 280, frames: 100, delay: 40, loop: 0 });
    return wideGif;
  };
  it.each([
    ['greentext', { kind: 'greentext', text: '>be me\n>draw every frame' }],
    ['a long greentext', { kind: 'greentext', text: '>be me\n'.repeat(40) }],
    ['rotate 45', { kind: 'effect', effect: 'rotate', value: { kind: 'integer', amount: 45 } }],
    ['rotate -30', { kind: 'effect', effect: 'rotate', value: { kind: 'integer', amount: -30 } }],
    ['rotate 90', { kind: 'effect', effect: 'rotate', value: { kind: 'integer', amount: 90 } }],
    ['boom', { kind: 'effect', effect: 'boom' }],
  ] satisfies [string, ImageOperation][])(
    '%s draws only the frames it encodes',
    async (_name, op) => {
      const input = await gif512x280();
      const drawn = await renderRung(input, op, 512, fullBudget);
      const fit = budgetFrames(drawn.width * drawn.pageHeight);
      expect(fit).toBeLessThan(100);
      expect(drawn.pages).toBe(fit);
      const result = await renderImage(input, op);
      expect(result.pages).toBe(drawn.pages);
    },
    60_000,
  );

  it.each([
    ['square', 256, 256, 100],
    ['landscape', 498, 280, 100],
    ['tall', 32, 256, 15],
  ])('petpet decodes a %s animation within the pixel budget', async (_name, width, height, fit) => {
    const input = await makeGif({ width, height, frames: 100, delay: 40, loop: 0 });
    const { decoded } = await buildRung(input, { kind: 'petpet' }, 512);
    expect(decoded).toBe(fit);
  });

  it('renders a caption over the budget as sampling it after would', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 100, delay: 40, loop: 0 });
    const result = await renderImage(input, caption);
    const captioned = await applyCaption(
      await decodeFrames(input, { maxWidth: 512, upscale: true }),
      'hello there',
    );
    const fit = budgetFrames(captioned.width * captioned.pageHeight);
    expect(fit).toBeLessThan(100);
    const expected = await encodeGif(sampleFrames(captioned, fit));
    expect(result.gif.equals(expected)).toBe(true);
  }, 60_000);
});

describe('size ladder', () => {
  /**
   * Pixels and pages each rung encodes, the later rungs kept to the first rung's frames (and a
   * pipe to the source frames it decoded), as `renderImage` keeps them.
   */
  async function rungs(input: Buffer, op: ImageOperation) {
    const out: { width: number; pages: number; pixels: number }[] = [];
    let budget = fullBudget;
    let sources: number | undefined;
    for (const maxWidth of [512, 384, 256]) {
      const { frames, decoded } = await buildRung(input, op, maxWidth, budget, undefined, sources);
      // The op kept to the budget itself: the encode's backstop never samples it again.
      expect(frames.pages, `${maxWidth}`).toBeLessThanOrEqual(
        budgetFrames(frames.width * frames.pageHeight, budget),
      );
      sources ??= decoded;
      if (budget === fullBudget || frames.pages < budget.frames) budget = { frames: frames.pages };
      out.push({
        width: frames.width,
        pages: frames.pages,
        pixels: frames.pages * frames.width * frames.pageHeight,
      });
    }
    return out;
  }

  // Built once: every case below reads the same tall still and the same 60-page tall GIF.
  let tallStill: Promise<Buffer> | undefined;
  let tallGif: Promise<Buffer> | undefined;
  const still1400 = () => {
    tallStill ??= makePng({ width: 512, height: 1400 });
    return tallStill;
  };
  const gif1600 = () => {
    tallGif ??= makeGif({ width: 512, height: 1600, frames: 60, delay: 40, loop: 0 });
    return tallGif;
  };

  const expectNeverRises = (steps: { pages: number; pixels: number }[], name: string) => {
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]?.pages, name).toBeLessThanOrEqual(steps[i - 1]?.pages ?? 0);
      expect(steps[i]?.pixels, name).toBeLessThanOrEqual(steps[i - 1]?.pixels ?? 0);
    }
  };

  it('a tall still never moves in more frames on a narrower rung', async () => {
    // 512 x 2048: 7 frames at 512 px; at 384 px 13 would fit, which encoded more pixels.
    const input = await makePng({ width: 512, height: 2048 });
    const steps = await rungs(input, { kind: 'effect', effect: 'rainbow' });
    expect(steps.map((step) => step.pages)).toEqual([7, 7, 7]);
    expectNeverRises(steps, 'rainbow');
  }, 60_000);

  it.each([
    'spin',
    'shake',
    'zoom',
    'bounce',
    'slide',
    'fade',
    'glitch',
    'swirl',
    'bulge',
    'implode',
    'explode',
    'magik',
    'wave',
    'ripple',
    'boom',
  ] as const)(
    '%s encodes no more pixels on a narrower rung',
    async (effect) => {
      expectNeverRises(
        await rungs(await still1400(), { kind: 'effect', effect }),
        `${effect} still`,
      );
      expectNeverRises(await rungs(await gif1600(), { kind: 'effect', effect }), `${effect} gif`);
    },
    60_000,
  );

  it.each([
    'spin > rainbow',
    'squish > spin',
    'deepfry > squish > spin',
    'squish > spin > invert > hflip > rainbow',
    'spin > rotate 45',
    'deepfry > swirl',
    'magik > jpeg > speed',
    'zoom > glitch > tint blue',
    'bulge 8 > spin > boomerang',
  ])(
    'the pipe %s encodes no more pixels on a narrower rung',
    async (text) => {
      expectNeverRises(await rungs(await still1400(), pipe(text)), `${text} still`);
      expectNeverRises(await rungs(await gif1600(), pipe(text)), `${text} gif`);
    },
    60_000,
  );

  // A step that makes frames for a tall page, then one that makes the page small (`circle`), then
  // one that makes frames again: a narrower rung fits more of the first step's frames (a 256 x
  // 1024 page four times as many as a 512 x 2048 one), which the last step plays on. Kept to the
  // frames of the rung before (18, then 11), not only the first's (18, which let 256 px make 16),
  // they never rise.
  let still2048: Promise<Buffer> | undefined;
  it.each([
    'bounce > circle > bounce',
    'bounce > circle > wave',
    'bounce > hflip > circle > wave 1 > bounce',
  ])(
    'the pipe %s on a tall still moves in no more frames on a narrower rung',
    async (text) => {
      still2048 ??= makePng({ width: 512, height: 2048 });
      const steps = await rungs(await still2048, pipe(text));
      expectNeverRises(steps, text);
      expect(steps[0]?.pages).toBeGreaterThan(steps[1]?.pages ?? 0);
    },
    60_000,
  );

  it.each<[string, ImageOperation]>([
    ['gif', { kind: 'gif' }],
    ['caption', caption],
    ['motivate', { kind: 'motivate', top: 'TITLE', bottom: 'under it' }],
    ['deepfry', { kind: 'effect', effect: 'deepfry' }],
    ['reverse', { kind: 'effect', effect: 'reverse' }],
    ['jumble', { kind: 'effect', effect: 'jumble' }],
    ['boomerang', { kind: 'effect', effect: 'boomerang' }],
    ['boom', { kind: 'effect', effect: 'boom' }],
    ['the pipe boomerang > deepfry', pipe('boomerang > deepfry')],
    ['the pipe reverse > spin > jumble', pipe('reverse > spin > jumble')],
    ['the pipe speed > speed > freeze', pipe('speed > speed > freeze')],
  ])(
    '%s keeps a tall animation to the first rung frames',
    async (name, op) => {
      // More than 50 pages of 512 x 1600: a narrower rung's strip could hold more of them.
      expectNeverRises(await rungs(await gif1600(), op), name);
    },
    60_000,
  );
});
