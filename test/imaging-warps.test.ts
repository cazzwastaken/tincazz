import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyEffect,
  bulgeField,
  effectParam,
  explodeAmount,
  explodeField,
  identityField,
  implodeAmount,
  implodeField,
  limits,
  poseTimeline,
  poseTiming,
  rippleField,
  swirlAngle,
  swirlField,
  type WarpField,
  waveField,
} from '../src/features/imaging/index.js';
import { mapOf, pattern } from './support/warp.js';

/** Each warp's field at an amount from 0 (none) to 1 (strong). */
const fields = {
  swirl: (w: number, h: number, a: number) => swirlField(w, h, a * 4 * Math.PI),
  bulge: (w: number, h: number, a: number) => bulgeField(w, h, a * 0.8),
  implode: (w: number, h: number, a: number) => implodeField(w, h, a * 0.8),
  explode: (w: number, h: number, a: number) => explodeField(w, h, a * 0.75),
  wave: (w: number, h: number, a: number) => waveField(w, h, a * 20, 40, 0.3),
  ripple: (w: number, h: number, a: number) => rippleField(w, h, a * 6, 30, 0.6, 0.4),
} as const satisfies Record<string, (w: number, h: number, a: number) => WarpField>;

const names = Object.keys(fields) as (keyof typeof fields)[];

describe('warp fields', () => {
  it('every field is the identity at amount 0', () => {
    for (const name of names) {
      for (const [w, h] of [
        [16, 12],
        [33, 70],
        [1, 1],
      ] as const) {
        const map = mapOf(fields[name](w, h, 0), w, h);
        const identity = mapOf(identityField(w), w, h);
        for (let i = 0; i < map.length; i++) {
          expect(Math.abs((map[i] ?? 0) - (identity[i] ?? 0)), `${name} ${w}x${h}`).toBeLessThan(
            1e-3,
          );
        }
      }
    }
  });

  it('keeps every sample inside the frame at any amount and size, with no NaN', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...names),
        fc.integer({ min: 1, max: 80 }),
        fc.integer({ min: 1, max: 80 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (name, w, h, amount) => {
          const map = mapOf(fields[name](w, h, amount), w, h);
          for (let i = 0; i < map.length; i += 2) {
            const x = map[i] ?? Number.NaN;
            const y = map[i + 1] ?? Number.NaN;
            expect(x >= 0 && x <= w && y >= 0 && y <= h, `${name} ${w}x${h} ${x},${y}`).toBe(true);
          }
        },
      ),
    );
  });

  it('lens warps are symmetric about the centre (not explode, whose shards are irregular)', () => {
    const w = 24;
    const h = 18;
    for (const name of ['swirl', 'bulge', 'implode'] as const) {
      const map = mapOf(fields[name](w, h, 0.7), w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 2;
          const j = ((h - 1 - y) * w + (w - 1 - x)) * 2;
          // The mirrored pixel samples the mirrored point.
          expect((map[i] ?? 0) + (map[j] ?? 0), name).toBeCloseTo(w, 3);
          expect((map[i + 1] ?? 0) + (map[j + 1] ?? 0), name).toBeCloseTo(h, 3);
        }
      }
    }
  });

  it('bulge magnifies the middle and implode shrinks it; the edge of each lens stays put', () => {
    const w = 101;
    const centre = 50;
    const at = (map: Float32Array, x: number, y: number) => map[(y * w + x) * 2] ?? 0;
    const bulged = mapOf(bulgeField(w, w, 0.6), w, w);
    const imploded = mapOf(implodeField(w, w, 0.6), w, w);
    // One pixel out from the middle moves less than a pixel through the source when magnified.
    expect(at(bulged, centre + 1, centre) - at(bulged, centre, centre)).toBeLessThan(0.5);
    expect(at(imploded, centre + 1, centre) - at(imploded, centre, centre)).toBeGreaterThan(1);
    // The fisheye reaches the corners, which stay; its edges show points further in.
    expect(at(bulged, 0, 0)).toBeCloseTo(0.5, 1);
    expect(at(bulged, w - 1, centre)).toBeLessThan(w - 5);
    // Implode's lens is the inscribed circle: its rim, at the middle of each edge, stays.
    expect(at(imploded, w - 1, centre)).toBeCloseTo(w - 0.5, 1);
  });

  it('explode magnifies the middle a finite amount, shatters into shards and flashes', () => {
    const w = 201;
    const centre = 100;
    const xy = new Float32Array(w * w * 2);
    const light = new Float32Array(w * w);
    explodeField(w, w, 0.75)(xy, 0, w, light);
    const at = (x: number, y: number) => [xy[(y * w + x) * 2] ?? 0, xy[(y * w + x) * 2 + 1] ?? 0];
    // Magnified in the middle, but a pixel still moves through the source (no blurred disc).
    const step = (at(centre + 2, centre)[0] ?? 0) - (at(centre, centre)[0] ?? 0);
    expect(step).toBeGreaterThan(0.4);
    expect(step).toBeLessThan(1.2);
    // The push reaches the corners, which stay, like bulge's; the edges show points further in.
    expect(at(0, 0)[0]).toBeLessThan(2);
    expect(at(w - 1, centre)[0]).toBeLessThan(w - 10);
    // Shards: points at the same distance from the middle are pushed by different amounts.
    const pulls = new Set<number>();
    for (let k = 0; k < 24; k++) {
      const angle = (k / 24) * 2 * Math.PI;
      const x = Math.round(centre + 60 * Math.cos(angle));
      const y = Math.round(centre + 60 * Math.sin(angle));
      const [sx = 0, sy = 0] = at(x, y);
      pulls.add(Math.round(Math.hypot(sx - centre - 0.5, sy - centre - 0.5)));
    }
    expect(pulls.size).toBeGreaterThan(4);
    // A white flash in the middle, dark cracks between the shards, next to nothing at the rim.
    expect(light[centre * w + centre]).toBeGreaterThan(0.8);
    expect(Math.min(...light)).toBeLessThan(-0.3);
    expect(Math.abs(light[0] ?? 1)).toBeLessThan(0.01);
    explodeField(w, w, 0)(xy, 0, w, light);
    expect(light.every((v) => v === 0)).toBe(true);
  });

  it('no lens warp folds the image over itself: distance from the centre only grows', () => {
    const w = 201;
    const centre = 100;
    for (const name of ['bulge', 'implode', 'explode'] as const) {
      for (const amount of [0.25, 0.5, 1]) {
        const map = mapOf(fields[name](w, w, amount), w, w);
        let last = -1;
        for (let x = centre; x < w; x++) {
          const sx = map[(centre * w + x) * 2] ?? 0;
          expect(sx, `${name} ${amount} at ${x}`).toBeGreaterThanOrEqual(last);
          last = sx;
        }
      }
    }
  });

  it('ripple lights its rings within its gloss, both ways, and not at all without gloss', () => {
    const w = 60;
    const h = 40;
    const light = new Float32Array(w * h);
    rippleField(w, h, 4, 12, 0.25, 0.3)(new Float32Array(w * h * 2), 0, h, light);
    expect(Math.max(...light)).toBeGreaterThan(0.1);
    expect(Math.min(...light)).toBeLessThan(-0.1);
    for (const v of light) expect(Math.abs(v)).toBeLessThanOrEqual(0.3 + 1e-6);
    // Narrow glints, not broad bands: most of the picture stays near its own colour.
    const bright = light.filter((v) => v > 0.15).length;
    expect(bright).toBeGreaterThan(0);
    expect(bright / light.length).toBeLessThan(0.1);
    rippleField(w, h, 4, 12, 0.25, 0)(new Float32Array(w * h * 2), 0, h, light);
    expect(light.every((v) => v === 0)).toBe(true);
  });

  it('implode and explode already move the picture visibly at strength 1', () => {
    const w = 200;
    const furthest = (field: WarpField) => {
      const map = mapOf(field, w, w);
      let most = 0;
      for (let i = 0; i < map.length; i += 2) {
        const x = (i / 2) % w;
        const y = Math.floor(i / 2 / w);
        most = Math.max(most, Math.hypot((map[i] ?? 0) - x - 0.5, (map[i + 1] ?? 0) - y - 0.5));
      }
      return most;
    };
    // At least 3% of the side somewhere (strength 1 of implode once moved 1%).
    expect(furthest(implodeField(w, w, implodeAmount(1)))).toBeGreaterThan(0.03 * w);
    expect(furthest(explodeField(w, w, explodeAmount(1)))).toBeGreaterThan(0.03 * w);
    expect(implodeAmount(10)).toBeLessThan(1);
    expect(explodeAmount(10)).toBeLessThan(1);
  });

  it('swirl turns either way, the same amount', () => {
    expect(swirlAngle(-5)).toBeCloseTo(-swirlAngle(5));
    expect(swirlAngle(10)).toBeCloseTo(4 * Math.PI);
    expect(swirlAngle(0)).toBe(0);
    expect(effectParam('swirl')).toMatchObject({ min: -10, max: 10, default: 5 });
  });
});

describe('warp effects', () => {
  const pose = ['swirl', 'bulge', 'implode', 'explode'] as const;
  const moving = ['wave', 'ripple'] as const;

  it.each(pose)('%s eases a still in and out, and warps every frame of an animation', async (e) => {
    const still = await applyEffect(pattern(40, 30), e);
    expect([still.width, still.pageHeight, still.pages]).toEqual([40, 30, 2 * poseTiming.ease]);
    expect(still.delay).toEqual(poseTimeline().map((frame) => frame.delay));
    expect(still.loop).toBe(0);
    // The first frame is the source itself; the hold is not.
    const bytes = 40 * 30 * 4;
    expect(still.data.subarray(0, bytes).equals(pattern(40, 30).data)).toBe(true);
    expect(
      still.data
        .subarray(poseTiming.ease * bytes, (poseTiming.ease + 1) * bytes)
        .equals(pattern(40, 30).data),
    ).toBe(false);

    const animation = pattern(40, 30, 3, 80);
    const out = await applyEffect({ ...animation, loop: 2 }, e);
    expect([out.width, out.pageHeight, out.pages, out.delay, out.loop]).toEqual([
      40,
      30,
      3,
      [80, 80, 80],
      2,
    ]);
  });

  it.each(moving)('%s moves a still through one loop and an animation in step', async (e) => {
    const still = await applyEffect(pattern(40, 30), e);
    expect(still.pages).toBe(12);
    expect(still.loop).toBe(0);
    const bytes = 40 * 30 * 4;
    expect(still.data.subarray(0, bytes).equals(still.data.subarray(bytes, 2 * bytes))).toBe(false);
    const out = await applyEffect(pattern(40, 30, 60, 40), e);
    expect(out.pages).toBeGreaterThanOrEqual(60);
    expect(out.pages).toBeLessThanOrEqual(limits.maxFrames);
  });

  it.each([...pose, ...moving])('%s is the same every time and takes a strength', async (e) => {
    const src = pattern(36, 28);
    const a = await applyEffect(src, e);
    const b = await applyEffect(src, e, { value: { kind: 'integer', amount: 5 } });
    expect(a.data.equals(b.data)).toBe(true);
    const strong = await applyEffect(src, e, { value: { kind: 'integer', amount: 10 } });
    expect(strong.data.equals(a.data)).toBe(false);
  });

  it.each([...pose, ...moving])('%s copes with tiny and thin frames', async (e) => {
    for (const [w, h] of [
      [1, 1],
      [2, 40],
      [40, 1],
    ] as const) {
      const out = await applyEffect(pattern(w, h), e, { value: { kind: 'integer', amount: 10 } });
      expect([out.width, out.pageHeight], `${w}x${h}`).toEqual([w, h]);
    }
  });

  it.each([...pose, 'magik', ...moving] as const)(
    '%s moves a tall still in only the frames the encode budget keeps',
    async (e) => {
      // 512 x 2048 is about a million pixels a frame: 7 fit limits.encodePixels.
      const tall = { ...pattern(1, 1), width: 512, pageHeight: 2048 };
      tall.data = Buffer.alloc(512 * 2048 * 4, 200);
      const out = await applyEffect(tall, e);
      expect(out.pages * 512 * 2048).toBeLessThanOrEqual(limits.encodePixels);
      expect(out.pages).toBeGreaterThanOrEqual(6);
    },
  );

  it('a swirl of 0 gives the image back as it is', async () => {
    const src = pattern(30, 20);
    const out = await applyEffect(src, 'swirl', { value: { kind: 'integer', amount: 0 } });
    expect([out.pages, out.width, out.pageHeight]).toEqual([1, 30, 20]);
    expect(out.data.equals(src.data)).toBe(true);
  });

  it('a negative swirl mirrors a positive one', async () => {
    const out = (amount: number) =>
      applyEffect(pattern(30, 30), 'swirl', { value: { kind: 'integer', amount } });
    const [left, right] = await Promise.all([out(-5), out(5)]);
    expect(left.data.equals(right.data)).toBe(false);
    expect(left.pages).toBe(right.pages);
  });
});
