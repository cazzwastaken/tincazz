import { describe, expect, it } from 'vitest';
import {
  identityField,
  lightRows,
  limits,
  motionWarp,
  poseTimeline,
  poseTiming,
  poseWarp,
  sampleRows,
  stillPose,
  type WarpEdge,
  type WarpField,
  warpEvery,
  warpSliceRows,
} from '../src/features/imaging/index.js';
import { mapOf, pattern, turnsDuring } from './support/warp.js';

/** Samples one page through a field. */
function sampled(
  src: Buffer,
  width: number,
  height: number,
  field: WarpField,
  edge: WarpEdge = 'clamp',
): Buffer {
  const dst = Buffer.alloc(width * height * 4);
  const view = new Uint8ClampedArray(dst.buffer, dst.byteOffset, dst.length);
  sampleRows(src, view, width, height, mapOf(field, width, height), edge, 0, height);
  return dst;
}

/** Every pixel shows the point `dx`, `dy` away from it (scaled by `amount`). */
function shiftField(width: number, dx: number, dy: number): (amount: number) => WarpField {
  return (amount) => (xy, from, to) => {
    for (let y = from, m = from * width * 2; y < to; y++) {
      for (let x = 0; x < width; x++, m += 2) {
        xy[m] = x + 0.5 + dx * amount;
        xy[m + 1] = y + 0.5 + dy * amount;
      }
    }
  };
}

describe('warp sampling', () => {
  it('the identity map gives every pixel back exactly, half-transparent ones included', () => {
    const src = pattern(19, 13);
    expect(sampled(src.data, 19, 13, identityField(19)).equals(src.data)).toBe(true);
  });

  it('a whole-pixel shift moves the image exactly', () => {
    const src = pattern(10, 8);
    const out = sampled(src.data, 10, 8, shiftField(10, 2, 1)(1));
    const at = (data: Buffer, x: number, y: number) => [
      ...data.subarray((y * 10 + x) * 4, (y * 10 + x) * 4 + 4),
    ];
    expect(at(out, 3, 4)).toEqual(at(src.data, 5, 5));
    expect(at(out, 0, 0)).toEqual(at(src.data, 2, 1));
  });

  it('blends on premultiplied alpha: no dark fringe next to a transparent pixel', () => {
    // An opaque red pixel next to a transparent black one, sampled halfway between them.
    const src = Buffer.from([255, 0, 0, 255, 0, 0, 0, 0]);
    const halfway: WarpField = (xy) => {
      xy.set([1, 0.5, 1, 0.5]);
    };
    const out = sampled(src, 2, 1, halfway);
    expect([...out.subarray(0, 4)]).toEqual([255, 0, 0, 128]);
  });

  it('reads outside the source as its edge or as transparent', () => {
    const src = Buffer.from([10, 20, 30, 255, 40, 50, 60, 255]);
    const outside: WarpField = (xy) => {
      xy.set([-5, 0.5, 9, 0.5]);
    };
    expect([...sampled(src, 2, 1, outside, 'clamp')]).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);
    expect([...sampled(src, 2, 1, outside, 'transparent')]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    // Half a pixel past the edge fades to half coverage, keeping the colour.
    const edge: WarpField = (xy) => {
      xy.set([0, 0.5, 2, 0.5]);
    };
    expect([...sampled(src, 2, 1, edge, 'transparent')]).toEqual([
      10, 20, 30, 128, 40, 50, 60, 128,
    ]);
  });

  it('a point that is not a number reads as transparent instead of failing', () => {
    const src = Buffer.from([10, 20, 30, 255]);
    const broken: WarpField = (xy) => {
      xy.set([Number.NaN, 0.5]);
    };
    expect([...sampled(src, 1, 1, broken)]).toEqual([0, 0, 0, 0]);
  });

  it('light brightens towards white and darkens towards black, keeping alpha', () => {
    const dst = new Uint8ClampedArray([100, 200, 0, 90, 100, 200, 0, 90, 100, 200, 0, 90]);
    lightRows(dst, Float32Array.from([0.5, -0.5, 0]), 3, 0, 1);
    expect([...dst]).toEqual([178, 228, 128, 90, 50, 100, 0, 90, 100, 200, 0, 90]);
  });
});

describe('warp engine', () => {
  it('maps every frame of an animation, keeping size and timing', async () => {
    const src = pattern(20, 14, 3, 90);
    const out = await warpEvery(src, identityField(20), { edge: 'clamp' }, undefined);
    expect(out.data.equals(src.data)).toBe(true);
    expect([out.width, out.pageHeight, out.pages, out.delay]).toEqual([20, 14, 3, [90, 90, 90]]);
  });

  it('turns a still into an ease in, a hold and an ease out', () => {
    const timeline = poseTimeline();
    expect(timeline).toHaveLength(2 * poseTiming.ease);
    expect(timeline[0]).toEqual({ amount: 0, delay: poseTiming.restMs });
    expect(timeline[poseTiming.ease]).toEqual({ amount: 1, delay: poseTiming.holdMs });
    const amounts = timeline.map((frame) => frame.amount);
    // Rising to the hold, then falling back through the same steps.
    for (let i = 1; i <= poseTiming.ease; i++) {
      expect(amounts[i] ?? 0).toBeGreaterThan(amounts[i - 1] ?? 0);
    }
    expect(amounts.slice(poseTiming.ease + 1)).toEqual(amounts.slice(1, poseTiming.ease).reverse());
  });

  it('a still pose fits the encode budget, keeping the rest, the hold and the loop length', () => {
    const loopMs = (timeline: { delay: number }[]) => timeline.reduce((sum, f) => sum + f.delay, 0);
    const full = poseTimeline();
    for (const frames of [2, 3, 4, 7, 11]) {
      const timeline = poseTimeline(frames);
      expect(timeline.length, `${frames}`).toBeLessThanOrEqual(frames);
      expect(timeline.length, `${frames}`).toBeGreaterThanOrEqual(frames - 1);
      expect(timeline[0]?.amount).toBe(0);
      expect(timeline.some((frame) => frame.amount === 1)).toBe(true);
      expect(loopMs(timeline)).toBe(loopMs(full));
    }
    expect(poseTimeline(1)).toEqual([{ amount: 1, delay: 0 }]);
    // 512 x 2048 is about a million pixels: 7 fit the budget, so 6 frames.
    expect(stillPose({ width: 512, pageHeight: 2048 })).toHaveLength(6);
    expect(stillPose({ width: 512, pageHeight: 512 })).toEqual(full);
    for (const [width, pageHeight] of [
      [512, 1024],
      [512, 2048],
      [300, 4000],
    ] as const) {
      expect(stillPose({ width, pageHeight }).length * width * pageHeight).toBeLessThanOrEqual(
        limits.encodePixels,
      );
    }
  });

  it('a pose warp eases a still and warps each frame of an animation at full strength', async () => {
    const field = shiftField(12, 3, 0);
    const still = await poseWarp(pattern(12, 9), field, { edge: 'clamp' }, undefined);
    expect(still.pages).toBe(2 * poseTiming.ease);
    expect(still.delay).toEqual(poseTimeline().map((frame) => frame.delay));
    const bytes = 12 * 9 * 4;
    const page = (frames: { data: Buffer }, index: number) =>
      frames.data.subarray(index * bytes, (index + 1) * bytes);
    expect(page(still, 0).equals(pattern(12, 9).data)).toBe(true);
    const full = await warpEvery(pattern(12, 9), field(1), { edge: 'clamp' }, undefined);
    expect(page(still, poseTiming.ease).equals(full.data)).toBe(true);

    const animation = { ...pattern(12, 9, 3, 80), loop: 4 };
    const out = await poseWarp(animation, field, { edge: 'clamp' }, undefined);
    expect([out.pages, out.delay, out.loop]).toEqual([3, [80, 80, 80], 4]);
  });

  it('a moving warp loops whole cycles over a still or an animation', async () => {
    const phases: number[] = [];
    const fieldAt = (phase: number) => {
      phases.push(phase);
      return identityField(8);
    };
    const still = { frames: 10, delay: 50, periodMs: 500 };
    const one = await motionWarp(pattern(8, 6), still, fieldAt, { edge: 'clamp' }, undefined);
    expect([one.pages, one.loop]).toEqual([10, 0]);
    expect(phases).toEqual(Array.from({ length: 10 }, (_, i) => i / 10));
    phases.length = 0;
    // 40 frames of 50 ms are 2 s: 4 cycles of 500 ms.
    await motionWarp(pattern(8, 6, 40, 50), still, fieldAt, { edge: 'clamp' }, undefined);
    expect(phases[10]).toBeCloseTo(0);
    expect(phases[5]).toBeCloseTo(0.5);
  });

  it('a moving warp still moves on a slow GIF, every frame at a new phase', async () => {
    const phases: number[] = [];
    const fieldAt = (phase: number) => {
      phases.push(phase);
      return identityField(8);
    };
    // A 3-page slideshow of 1 s, 2 s and 0.5 s frames, repeated to the still's 12 frames (14 s):
    // whole seconds would put most frames on the same phase.
    const slideshow = { ...pattern(8, 6, 3), delay: [1000, 2000, 500] };
    const still = { frames: 12, delay: 80, periodMs: 1000 };
    const out = await motionWarp(slideshow, still, fieldAt, { edge: 'clamp' }, undefined);
    expect(out.pages).toBe(12);
    expect(phases).toHaveLength(12);
    for (let i = 1; i < phases.length; i++) {
      expect(Math.abs((phases[i] ?? 0) - (phases[i - 1] ?? 0)), `frame ${i}`).toBeGreaterThan(0.1);
    }
    expect(new Set(phases.map((phase) => phase.toFixed(3))).size).toBeGreaterThanOrEqual(6);
  });

  it('takes a turn of the event loop between slices of rows, and stops when aborted', async () => {
    // 4 pages of 3 slices each: other callbacks get to run between them.
    const width = 64;
    const height = warpSliceRows(width) * 3;
    const src = pattern(width, height, 4);
    const field = shiftField(width, 0.5, 0.25)(1);
    const turns = await turnsDuring(() => warpEvery(src, field, { edge: 'clamp' }, undefined));
    expect(turns).toBeGreaterThanOrEqual(4 * 3 - 1);

    const controller = new AbortController();
    const warping = warpEvery(src, field, { edge: 'clamp' }, controller.signal);
    controller.abort();
    await expect(warping).rejects.toThrow();
  });
});
