import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyEffect,
  boomScene,
  budgetFrames,
  type Frames,
  flashAlpha,
  halveFrames,
  overlayIntroFrames,
  overlaySourceFrames,
  sampleFrames,
  sheetFrame,
} from '../src/features/imaging/index.js';

/** A frame strip whose pixels all differ by position and page, with `alpha` on every pixel. */
function strip(width: number, height: number, pages = 1, delay = 100, alpha = 255): Frames {
  const data = Buffer.alloc(width * height * 4 * pages);
  for (let i = 0; i < data.length; i += 4) {
    const p = i / 4;
    data[i] = (p * 7) % 256;
    data[i + 1] = (p * 13) % 256;
    data[i + 2] = (Math.floor(p / (width * height)) * 40) % 256;
    data[i + 3] = alpha;
  }
  return {
    data,
    width,
    pageHeight: height,
    pages,
    delay: Array.from({ length: pages }, () => (pages > 1 ? delay : 0)),
    loop: 0,
  };
}

const bytes = (frames: Frames) => frames.width * frames.pageHeight * 4;
const page = (frames: Frames, index: number) =>
  frames.data.subarray(index * bytes(frames), (index + 1) * bytes(frames));
const alphaOf = (data: Buffer) => data.filter((_, i) => i % 4 === 3);

describe('boom timeline', () => {
  it('plays every cell of the sheet once, in its order, spark before glow', () => {
    const cells = Array.from({ length: 1000 }, (_, i) => sheetFrame(boomScene.sheet, i / 1000));
    const steps = [...new Set(cells)];
    expect(steps).toHaveLength(boomScene.sheet.frames);
    expect(steps.slice(0, 3)).toEqual([1, 0, 2]);
    expect(new Set(steps)).toEqual(new Set(Array.from({ length: 16 }, (_, i) => i)));
    // Past the end of the intro the last cell stays.
    expect(sheetFrame(boomScene.sheet, 1)).toBe(15);
    expect(sheetFrame(boomScene.sheet, -1)).toBe(1);
  });

  it('flashes only from the reveal on, up to its peak, then out', async () => {
    const flash = boomScene.flash;
    if (!flash || boomScene.revealAt === undefined) throw new Error('boom has a flash and reveal');
    // A flash over the black before the reveal would turn it grey.
    expect(flash.start).toBeGreaterThanOrEqual(boomScene.revealAt - 0.05);
    expect(flashAlpha(boomScene, 0)).toBe(0);
    expect(flashAlpha(boomScene, flash.start)).toBe(0);
    expect(flashAlpha(boomScene, flash.peak)).toBeCloseTo(flash.alpha);
    expect(flashAlpha(boomScene, flash.hold)).toBeCloseTo(flash.alpha);
    expect(flashAlpha(boomScene, flash.end)).toBe(0);
    expect(flashAlpha(boomScene, 1)).toBe(0);
    await fc.assert(
      fc.property(fc.double({ min: -1, max: 2, noNaN: true }), (q) => {
        const a = flashAlpha(boomScene, q);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(flash.alpha + 1e-9);
      }),
    );
  });

  it('splits any budget between the intro and the image without passing it', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200 }), (fit) => {
        const still = overlayIntroFrames(boomScene, fit, false);
        expect(still + 1).toBeLessThanOrEqual(Math.max(1, fit));
        const intro = overlayIntroFrames(boomScene, fit, true);
        const sources = overlaySourceFrames(boomScene, fit);
        expect(intro).toBeLessThanOrEqual(boomScene.introFrames);
        expect(sources).toBeGreaterThanOrEqual(1);
        // The animation keeps at least half of what fits.
        expect(sources).toBeGreaterThanOrEqual(Math.ceil(fit / 2));
        expect(intro + sources).toBeLessThanOrEqual(Math.max(2, fit));
      }),
    );
  });
});

describe('boom', () => {
  it('turns a still into the reveal, the untouched image held first', async () => {
    const src = strip(64, 48);
    const out = await applyEffect(src, 'boom');
    expect(out.pages).toBe(boomScene.introFrames + 1);
    expect(out.width).toBe(64);
    expect(out.pageHeight).toBe(48);
    expect(out.loop).toBe(0);
    expect(out.delay[0]).toBe(boomScene.holdMs);
    expect(out.delay.slice(1).reduce((a, b) => a + b, 0)).toBe(boomScene.introMs);
    expect(page(out, 0).equals(page(src, 0))).toBe(true);
    // The intro opens on the spark on black: dark corners, a bright middle.
    const spark = page(out, 1);
    const at = (x: number, y: number) => spark[(y * 64 + x) * 4] ?? 0;
    expect(at(0, 0)).toBeLessThan(40);
    expect(at(32, 24)).toBeGreaterThan(at(0, 0));
    // The flash frames are bright all over.
    const flash = page(out, 1 + Math.ceil(boomScene.introFrames * 0.25));
    let sum = 0;
    for (let i = 0; i < flash.length; i += 4) sum += flash[i] ?? 0;
    expect(sum / (flash.length / 4)).toBeGreaterThan(180);
  });

  it('keeps the clean image when the ladder or a pipe thins the frames', async () => {
    const src = strip(64, 48);
    // 512 x 1800 fits 8 frames: an even count, which `halveFrames` pairs up.
    const tall = await applyEffect(strip(16, 12), 'boom', { budget: { frames: 8 } });
    expect(tall.pages).toBe(8);
    const out = await applyEffect(src, 'boom');
    for (const thinned of [
      halveFrames(out),
      halveFrames(tall),
      sampleFrames(out, 5),
      sampleFrames(out, 2),
    ]) {
      const clean = thinned.width === 64 ? page(src, 0) : page(strip(16, 12), 0);
      expect(page(thinned, 0).equals(clean)).toBe(true);
      expect(thinned.delay[0]).toBeGreaterThanOrEqual(boomScene.holdMs);
    }
  });

  it('is the same every time', async () => {
    const src = strip(40, 40, 3);
    const a = await applyEffect(src, 'boom');
    const b = await applyEffect(src, 'boom');
    expect(a.data.equals(b.data)).toBe(true);
  });

  it('covers a transparent image in black before the reveal and gives its transparency back', async () => {
    const src = strip(32, 32, 1, 0, 0);
    const out = await applyEffect(src, 'boom');
    expect(alphaOf(page(out, 1)).every((a) => a === 255)).toBe(true);
    expect(alphaOf(page(out, 0)).every((a) => a === 0)).toBe(true);
  });

  it('plays an animation after the intro with its own frames, delays and loop count', async () => {
    const src = { ...strip(24, 24, 5, 70), loop: 2 };
    const out = await applyEffect(src, 'boom');
    const intro = overlayIntroFrames(boomScene, budgetFrames(24 * 24), true);
    expect(out.pages).toBe(intro + 5);
    expect(out.loop).toBe(2);
    expect(out.delay.slice(intro)).toEqual([70, 70, 70, 70, 70]);
    for (let p = 0; p < 5; p++) expect(page(out, intro + p).equals(page(src, p))).toBe(true);
  });

  it('gives a slideshow the same short intro, not a long black frame', async () => {
    const out = await applyEffect(strip(24, 24, 4, 2000), 'boom');
    const intro = overlayIntroFrames(boomScene, budgetFrames(24 * 24), true);
    expect(out.delay.slice(0, intro).every((d) => d <= 200)).toBe(true);
    expect(out.delay.slice(intro)).toEqual([2000, 2000, 2000, 2000]);
  });

  it('keeps to the frame budget on a long animation and a tall still', async () => {
    const long = await applyEffect(strip(512, 512, 40, 40), 'boom');
    expect(long.pages).toBe(budgetFrames(512 * 512));
    expect(long.delay.slice(overlayIntroFrames(boomScene, long.pages, true))).toHaveLength(
      overlaySourceFrames(boomScene, budgetFrames(512 * 512)),
    );
    const tall = await applyEffect(strip(512, 2048), 'boom');
    expect(tall.pages).toBe(budgetFrames(512 * 2048));
    expect(tall.delay[0]).toBe(boomScene.holdMs);
    const small = await applyEffect(strip(512, 512, 40, 40), 'boom', { budget: { frames: 4 } });
    expect(small.pages).toBe(4);
  }, 30_000);

  it('works on pages of one pixel and on very wide ones', async () => {
    for (const [w, h] of [
      [1, 1],
      [1, 300],
      [300, 1],
    ] as const) {
      const out = await applyEffect(strip(w, h), 'boom');
      expect(out.width).toBe(w);
      expect(out.pageHeight).toBe(h);
      expect(out.data.length).toBe(w * h * 4 * out.pages);
    }
  });

  it('stops between frames when the job is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      applyEffect(strip(64, 64), 'boom', { signal: controller.signal }),
    ).rejects.toThrow();
  });
});
