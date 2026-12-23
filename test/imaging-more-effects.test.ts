import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyEffect,
  boomerangPlan,
  budgetFrames,
  type EffectName,
  type Frames,
  fewFramesMessage,
  glitchFrames,
  ImagingError,
  jumbleOrder,
  limits,
  loopCycles,
  messages,
  motionFrames,
  parseEffectArgs,
  posterizeLevels,
  rotatedSize,
  spreadDelay,
  vignetteMask,
  zoomCrop,
} from '../src/features/imaging/index.js';
import { pixelAt } from './support/images.js';

/** A frame strip whose pixels all differ: red runs along x, green along y, blue by page. */
function gradient(width = 16, height = 12, pages = 1, delay = 100): Frames {
  const data = Buffer.alloc(width * height * 4 * pages);
  for (let page = 0; page < pages; page++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = ((page * height + y) * width + x) * 4;
        data[i] = (x * 15) % 256;
        data[i + 1] = (y * 20) % 256;
        data[i + 2] = (page * 40) % 256;
        data[i + 3] = 255;
      }
    }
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

/** Every pixel one colour (and alpha). */
function flat(width: number, height: number, rgba: [number, number, number, number], pages = 1) {
  const frames = gradient(width, height, pages);
  for (let i = 0; i < frames.data.length; i += 4) frames.data.set(rgba, i);
  return frames;
}

/** A gradient with alpha that varies per pixel (0, 128 and 255 in turn). */
function seeThrough(width = 16, height = 12, pages = 1): Frames {
  const frames = gradient(width, height, pages);
  for (let p = 0; p < frames.data.length / 4; p++)
    frames.data[p * 4 + 3] = [0, 128, 255][p % 3] ?? 0;
  return frames;
}

const alphas = (frames: Frames) => Buffer.from(frames.data.filter((_, i) => i % 4 === 3));
const integer = (amount: number) => ({ value: { kind: 'integer' as const, amount } });

async function rejected(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ImagingError);
  return (error as ImagingError).message;
}

describe('alpha and determinism', () => {
  const sameSize: EffectName[] = [
    'hue',
    'posterize',
    'sharpen',
    'vignette',
    'dither',
    'hflip',
    'vflip',
    'pixelate',
  ];

  it.each(sameSize)('%s keeps the size and timing', async (effect) => {
    const src = seeThrough(16, 12, 3);
    src.delay = [30, 40, 50];
    const out = await applyEffect(src, effect);
    expect([out.width, out.pageHeight, out.pages]).toEqual([16, 12, 3]);
    expect(out.delay).toEqual([30, 40, 50]);
  });

  it.each(['hue', 'posterize', 'sharpen', 'vignette', 'dither'] as const)(
    '%s keeps every pixel alpha',
    async (effect) => {
      const src = seeThrough(16, 12, 2);
      const out = await applyEffect(src, effect);
      expect(alphas(out).equals(alphas(src))).toBe(true);
    },
  );

  it.each([
    'hue',
    'posterize',
    'rainbow',
    'sharpen',
    'vignette',
    'dither',
    'glitch',
    'zoom',
    'bounce',
    'slide',
    'fade',
    'rotate',
    'tile',
    'stretch',
    'squish',
  ] as const)('%s is the same every time', async (effect) => {
    const a = await applyEffect(gradient(24, 20), effect);
    const b = await applyEffect(gradient(24, 20), effect);
    expect(a.data.equals(b.data)).toBe(true);
    expect(a.delay).toEqual(b.delay);
  });

  it('per-pixel effects give the event loop a turn between pages', async () => {
    for (const effect of ['vignette', 'dither', 'hue', 'glitch', 'posterize'] as const) {
      let ran = false;
      setImmediate(() => {
        ran = true;
      });
      await applyEffect(gradient(16, 12, 3), effect);
      expect(ran, effect).toBe(true);
    }
  });
});

describe('colour', () => {
  it('hue turns pure colours around the wheel and leaves greys alone', async () => {
    const red = flat(4, 4, [255, 0, 0, 255]);
    expect(pixelAt(await applyEffect(red, 'hue', integer(120)), 0)).toEqual([0, 255, 0]);
    expect(pixelAt(await applyEffect(red, 'hue', integer(240)), 0)).toEqual([0, 0, 255]);
    expect(pixelAt(await applyEffect(red, 'hue'), 0)).toEqual([0, 255, 255]);
    expect(pixelAt(await applyEffect(red, 'hue', integer(-120)), 0)).toEqual([0, 0, 255]);
    const grey = flat(4, 4, [90, 90, 90, 200]);
    expect((await applyEffect(grey, 'hue', integer(77))).data.equals(grey.data)).toBe(true);
  });

  it('hue keeps each colour lightness range, and a full turn in two steps is the source', async () => {
    const src = gradient(32, 13);
    const out = await applyEffect(src, 'hue', integer(100));
    for (let i = 0; i < src.data.length; i += 4) {
      const before = [...src.data.subarray(i, i + 3)];
      const after = [...out.data.subarray(i, i + 3)];
      expect(Math.max(...after)).toBe(Math.max(...before));
      expect(Math.min(...after)).toBe(Math.min(...before));
    }
    const back = await applyEffect(out, 'hue', integer(260));
    for (let i = 0; i < src.data.length; i++) {
      expect(Math.abs((back.data[i] ?? 0) - (src.data[i] ?? 0))).toBeLessThanOrEqual(2);
    }
  });

  it('posterize only uses its levels, including black and white', async () => {
    expect([...posterizeLevels(2)].every((v) => v === 0 || v === 255)).toBe(true);
    expect(new Set(posterizeLevels(4))).toEqual(new Set([0, 85, 170, 255]));
    for (const levels of [2, 3, 8]) {
      const allowed = new Set(posterizeLevels(levels));
      expect(allowed.size).toBe(levels);
      const out = await applyEffect(gradient(32, 13), 'posterize', integer(levels));
      for (let i = 0; i < out.data.length; i += 4) {
        for (let c = 0; c < 3; c++) expect(allowed.has(out.data[i + c] ?? -1)).toBe(true);
      }
    }
  });

  it('rainbow turns a still into a looping cycle that colours greys too', async () => {
    const grey = flat(8, 8, [128, 128, 128, 255]);
    const out = await applyEffect({ ...grey, loop: 1 }, 'rainbow');
    expect(out.pages).toBe(24);
    expect(out.loop).toBe(0);
    const colours = new Set(Array.from({ length: 24 }, (_, p) => pixelAt(out, p).join()));
    expect(colours.size).toBeGreaterThan(12);
    // Each frame keeps the grey's brightness as its largest channel.
    for (let p = 0; p < 24; p++) expect(Math.max(...pixelAt(out, p))).toBe(128);
    const alpha = await applyEffect(seeThrough(), 'rainbow');
    expect(alphas(alpha).subarray(0, 16 * 12)).toEqual(alphas(seeThrough()));
  });

  it('rainbow keeps near-greys next to their grey, with no blotches or coloured edges', async () => {
    // A grey, then neighbours a level or two off it (JPEG noise, an anti-aliased edge).
    const pixels: [number, number, number][] = [
      [128, 128, 128],
      [129, 128, 128],
      [128, 129, 128],
      [128, 128, 129],
      [129, 129, 128],
      [127, 128, 128],
      [128, 127, 129],
      [130, 128, 128],
      [128, 126, 128],
    ];
    const src = flat(pixels.length, 1, [0, 0, 0, 255]);
    pixels.forEach((rgb, x) => {
      src.data.set(rgb, x * 4);
    });
    const out = await applyEffect(src, 'rainbow');
    for (let page = 0; page < out.pages; page++) {
      const grey = pixelAt(out, page, 0, 0);
      pixels.forEach((rgb, x) => {
        const chroma = Math.max(...rgb) - Math.min(...rgb);
        const got = pixelAt(out, page, x, 0);
        for (let c = 0; c < 3; c++) {
          // A level or two of colour moves the output about as far, never to another hue.
          expect(Math.abs((got[c] ?? 0) - (grey[c] ?? 0))).toBeLessThanOrEqual(2 + 2 * chroma);
        }
      });
    }
  });

  it('rainbow blends from the cycle colour to a colour own hue as it gets more colourful', async () => {
    // Pure blue, still washed (chroma 40 of a 128 max) and then fully its own colour (chroma 80).
    const src = flat(3, 1, [0, 0, 0, 255]);
    src.data.set([128, 128, 128], 0);
    src.data.set([88, 88, 128], 4);
    src.data.set([48, 48, 128], 8);
    const out = await applyEffect(src, 'rainbow');
    // Frame 0 of the cycle is red: the grey is red, the faint blue between red and blue.
    expect(pixelAt(out, 0, 0, 0)).toEqual([128, 58, 58]);
    const faint = pixelAt(out, 0, 1, 0);
    expect(faint[0]).toBeGreaterThan(58);
    expect(faint[2]).toBeGreaterThan(58);
    expect(pixelAt(out, 0, 2, 0)).toEqual([48, 48, 128]);
  });
});

describe('filters', () => {
  it('sharpen leaves a flat colour as it is and boosts an edge', async () => {
    const plain = flat(8, 8, [100, 150, 200, 255]);
    expect((await applyEffect(plain, 'sharpen')).data.equals(plain.data)).toBe(true);
    const edge = flat(8, 8, [100, 100, 100, 255]);
    for (let y = 0; y < 8; y++)
      for (let x = 4; x < 8; x++) edge.data.fill(160, (y * 8 + x) * 4, (y * 8 + x) * 4 + 3);
    const out = await applyEffect(edge, 'sharpen');
    expect(pixelAt(out, 0, 3, 4)[0]).toBeLessThan(100);
    expect(pixelAt(out, 0, 4, 4)[0]).toBeGreaterThan(160);
  });

  it('vignette keeps the middle and darkens the corners', async () => {
    const mask = vignetteMask(40, 30);
    expect(mask[15 * 40 + 20]).toBe(256);
    expect(mask[0]).toBeLessThan(80);
    const out = await applyEffect(flat(40, 30, [200, 200, 200, 255]), 'vignette');
    expect(pixelAt(out, 0, 20, 15)).toEqual([200, 200, 200]);
    expect(pixelAt(out, 0, 0, 0)[0]).toBeLessThan(70);
    expect(pixelAt(out, 0, 39, 29)[0]).toBeLessThan(70);
  });

  it('dither uses only its palette and mixes it in proportion', async () => {
    const out = await applyEffect(flat(32, 32, [64, 128, 191, 255]), 'dither');
    let on = [0, 0, 0];
    for (let i = 0; i < out.data.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        expect([0, 255]).toContain(out.data[i + c]);
        if (out.data[i + c] === 255) on = on.map((n, k) => (k === c ? n + 1 : n));
      }
    }
    // A quarter, half and three quarters of the pixels lit, give or take the pattern.
    expect(on.map((n) => Math.round((n / 1024) * 4))).toEqual([1, 2, 3]);
    const three = await applyEffect(gradient(32, 12), 'dither', integer(3));
    for (let i = 0; i < three.data.length; i += 4) expect([0, 128, 255]).toContain(three.data[i]);
  });

  it('glitch flickers on a still, the same every time, and stays opaque on an opaque image', async () => {
    const out = await applyEffect(gradient(40, 30), 'glitch');
    expect(out.pages).toBe(6);
    expect(out.loop).toBe(0);
    expect(alphas(out).every((a) => a === 255)).toBe(true);
    const plans = glitchFrames(12, 40, 30);
    expect(plans).toEqual(glitchFrames(12, 40, 30));
    expect(plans.some((plan) => plan.bands.length === 0)).toBe(true);
    expect(plans.some((plan) => plan.bands.length > 0)).toBe(true);
    for (const plan of plans) {
      for (const band of plan.bands) {
        expect(band.top).toBeGreaterThanOrEqual(0);
        expect(band.bottom).toBeLessThanOrEqual(30);
      }
    }
  });

  it('dither dots are 2 px on every ladder rung, never 1 px', async () => {
    // A flat mid grey dithers to a pattern of dots: each dot one colour, its neighbour not always.
    const dotOf = async (width: number) => {
      const out = await applyEffect(flat(width, 16, [100, 100, 100, 255]), 'dither');
      const row = Array.from({ length: width }, (_, x) => pixelAt(out, 0, x, 0)[0]);
      // The first run of one value along the top row is one dot wide.
      return row.findIndex((v) => v !== row[0]);
    };
    expect(await dotOf(512)).toBe(2);
    expect(await dotOf(384)).toBe(2);
    expect(await dotOf(256)).toBe(2);
    expect(await dotOf(32)).toBe(2);
  });

  it('glitch holds each glitch for 100 ms of a fast animation', async () => {
    // Twelve identical 20 ms frames: a glitch per frame would flicker five times as fast.
    const page = gradient(40, 30);
    const src: Frames = {
      ...page,
      data: Buffer.concat(Array.from({ length: 12 }, () => page.data)),
      pages: 12,
      delay: Array.from({ length: 12 }, () => 20),
    };
    const out = await applyEffect(src, 'glitch');
    const bytes = 40 * 30 * 4;
    const frame = (p: number) => out.data.subarray(p * bytes, (p + 1) * bytes);
    for (let p = 1; p < 5; p++) expect(frame(p).equals(frame(0))).toBe(true);
    for (let p = 6; p < 10; p++) expect(frame(p).equals(frame(5))).toBe(true);
    // A still keeps one glitch per 100 ms frame.
    const still = await applyEffect(page, 'glitch');
    const differ = Array.from({ length: 5 }, (_, p) =>
      still.data
        .subarray(p * bytes, (p + 1) * bytes)
        .equals(still.data.subarray((p + 1) * bytes, (p + 2) * bytes)),
    );
    expect(differ.some((same) => !same)).toBe(true);
  });
});

describe('mirror and shape', () => {
  it('hflip and vflip mirror every frame exactly, and twice is the source', async () => {
    const src = seeThrough(7, 5, 2);
    const h = await applyEffect(src, 'hflip');
    const v = await applyEffect(src, 'vflip');
    for (let page = 0; page < 2; page++) {
      for (let y = 0; y < 5; y++) {
        for (let x = 0; x < 7; x++) {
          expect(pixelAt(h, page, x, y)).toEqual(pixelAt(src, page, 6 - x, y));
          expect(pixelAt(v, page, x, y)).toEqual(pixelAt(src, page, x, 4 - y));
        }
      }
    }
    expect((await applyEffect(h, 'hflip')).data.equals(src.data)).toBe(true);
    expect((await applyEffect(v, 'vflip')).data.equals(src.data)).toBe(true);
  });

  it('rotate turns a quarter clockwise by default, exactly', async () => {
    const src = gradient(16, 12, 2);
    const out = await applyEffect(src, 'rotate');
    expect([out.width, out.pageHeight, out.pages]).toEqual([12, 16, 2]);
    // The source's bottom-left corner is the output's top-left.
    expect(pixelAt(out, 1, 0, 0)).toEqual(pixelAt(src, 1, 0, 11));
    expect(pixelAt(out, 0, 11, 0)).toEqual(pixelAt(src, 0, 0, 0));
    const back = await applyEffect(src, 'rotate', integer(-90));
    expect(back.data.equals((await applyEffect(src, 'rotate', integer(270))).data)).toBe(true);
    const half = await applyEffect(src, 'rotate', integer(180));
    expect([half.width, half.pageHeight]).toEqual([16, 12]);
    expect(pixelAt(half, 0, 0, 0)).toEqual(pixelAt(src, 0, 15, 11));
  });

  it('reads a negative turn after ?rotate, or after the source', () => {
    const value = { kind: 'integer', amount: -90 };
    expect(parseEffectArgs('-90', 'rotate')).toEqual({ effect: 'rotate', value });
    expect(parseEffectArgs('rotate -90')).toEqual({ effect: 'rotate', value });
    expect(parseEffectArgs('<@12345678901234567> -90', 'rotate')).toMatchObject({
      effect: 'rotate',
      value,
    });
    expect(parseEffectArgs('-360', 'rotate')).toMatchObject({ error: 'value' });
  });

  it('rotate keeps any angle within the given width, page height and pixel count', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2048 }),
        fc.integer({ min: 1, max: 2048 }),
        fc.integer({ min: 1, max: 359 }),
        fc.integer({ min: 0, max: 1024 }),
        (width, height, degrees, extra) => {
          const maxWidth = width + extra;
          const out = rotatedSize(width, height, degrees, maxWidth);
          expect(out.width).toBeGreaterThanOrEqual(1);
          expect(out.height).toBeGreaterThanOrEqual(1);
          expect(out.width).toBeLessThanOrEqual(maxWidth);
          expect(out.height).toBeLessThanOrEqual(Math.max(height, limits.maxPageHeight));
          // Rounding can add at most one row and column.
          expect(out.width * out.height).toBeLessThanOrEqual(
            width * height + out.width + out.height + 1,
          );
        },
      ),
    );
    expect(rotatedSize(512, 256, 90)).toEqual({ width: 256, height: 512 });
    expect(rotatedSize(512, 256, 180)).toEqual({ width: 512, height: 256 });
    // A still may grow into its corners (up to the strip's pixels), never wider than the rung.
    expect(rotatedSize(512, 84, 45, 512, limits.maxStripPixels)).toEqual({
      width: 421,
      height: 421,
    });
    // A portrait on its side fills the rung's width instead of keeping its own (381 x 190).
    expect(rotatedSize(381, 765, 90, 512, limits.maxStripPixels)).toEqual({
      width: 512,
      height: 255,
    });
    expect(rotatedSize(381, 765, 90)).toEqual({ width: 381, height: 190 });
  });

  it('rotate turns a portrait on its side as wide as the rung allows', async () => {
    const src = gradient(30, 60, 2);
    const out = await applyEffect(src, 'rotate', { ...integer(90), maxWidth: 64 });
    expect([out.width, out.pageHeight, out.pages]).toEqual([60, 30, 2]);
    // The source's bottom-left corner is still the output's top-left.
    expect(pixelAt(out, 1, 0, 0)).toEqual(pixelAt(src, 1, 0, 59));
    const capped = await applyEffect(src, 'rotate', { ...integer(-90), maxWidth: 40 });
    expect([capped.width, capped.pageHeight]).toEqual([40, 20]);
  });

  it('rotate turns any other angle in one resample, centred on its canvas', async () => {
    const src = flat(40, 20, [200, 40, 10, 255]);
    for (const degrees of [30, 45, 135, -20]) {
      const out = await applyEffect(src, 'rotate', { ...integer(degrees), maxWidth: 64 });
      const box = rotatedSize(40, 20, degrees, 64, Math.floor(limits.maxStripPixels));
      expect([out.width, out.pageHeight]).toEqual([box.width, box.height]);
      // Corners clear, the middle the source's colour, untouched by a second resample.
      expect(out.data[3]).toBe(0);
      const centre = ((out.pageHeight >> 1) * out.width + (out.width >> 1)) * 4;
      expect([...out.data.subarray(centre, centre + 4)]).toEqual([200, 40, 10, 255]);
    }
  });

  it('rotate shrinking a strip far below half size filters it instead of aliasing', async () => {
    // One-pixel black and white rows, turned almost on their side to about a quarter of the size.
    const src = flat(20, 400, [0, 0, 0, 255]);
    for (let y = 0; y < 400; y += 2) src.data.fill(255, y * 20 * 4, (y + 1) * 20 * 4);
    for (let i = 3; i < src.data.length; i += 4) src.data[i] = 255;
    const out = await applyEffect(src, 'rotate', { ...integer(80), maxWidth: 100 });
    expect(out.width).toBe(100);
    const reds: number[] = [];
    for (let i = 0; i < out.data.length; i += 4) {
      if (out.data[i + 3] === 255) reds.push(out.data[i] ?? 0);
    }
    expect(reds.length).toBeGreaterThan(100);
    // Averaged to a flat grey, not stripes of black and white.
    for (const red of reds) expect(Math.abs(red - 128)).toBeLessThan(40);
  });

  it('rotate 45 shows the corners on a transparent canvas', async () => {
    const out = await applyEffect(flat(40, 40, [9, 9, 9, 255]), 'rotate', integer(45));
    expect(out.width).toBeLessThanOrEqual(40);
    expect(out.data[3]).toBe(0);
    const centre = ((out.pageHeight >> 1) * out.width + (out.width >> 1)) * 4;
    expect(out.data[centre + 3]).toBe(255);
  });

  it('stretch halves the height and squish halves the width', async () => {
    const stretched = await applyEffect(gradient(16, 12, 2), 'stretch');
    expect([stretched.width, stretched.pageHeight, stretched.pages]).toEqual([16, 6, 2]);
    const squished = await applyEffect(gradient(16, 12, 2), 'squish');
    expect([squished.width, squished.pageHeight, squished.pages]).toEqual([8, 12, 2]);
    const tiny = await applyEffect(gradient(1, 1), 'squish');
    expect([tiny.width, tiny.pageHeight]).toEqual([1, 1]);
  });

  it('tile repeats the shrunk frame in a count x count grid', async () => {
    const src = seeThrough(30, 21, 2);
    const out = await applyEffect(src, 'tile');
    expect([out.width, out.pageHeight, out.pages]).toEqual([30, 21, 2]);
    for (const [x, y] of [
      [0, 0],
      [3, 5],
      [9, 6],
    ] as const) {
      expect(pixelAt(out, 1, x + 10, y + 7)).toEqual(pixelAt(out, 1, x, y));
      expect(pixelAt(out, 1, x + 20, y + 14)).toEqual(pixelAt(out, 1, x, y));
    }
    const grid = await applyEffect(gradient(64, 50), 'tile', integer(8));
    expect([grid.width, grid.pageHeight]).toEqual([64, 48]);
    // Smaller than the grid: one pixel per cell.
    const small = await applyEffect(gradient(5, 3), 'tile', integer(8));
    expect([small.width, small.pageHeight]).toEqual([8, 8]);
  });
});

describe('motion', () => {
  it.each([
    ['zoom', 16],
    ['bounce', 16],
    ['slide', 18],
    ['fade', 16],
    ['glitch', 6],
    ['rainbow', 24],
  ] as const)('%s turns a still into a %i frame loop of the same size', async (effect, pages) => {
    const out = await applyEffect({ ...gradient(), loop: 1 }, effect);
    expect([out.width, out.pageHeight, out.pages, out.loop]).toEqual([16, 12, pages, 0]);
    expect(out.delay).toHaveLength(pages);
  });

  it.each(['zoom', 'bounce', 'slide', 'fade', 'glitch', 'rainbow'] as const)(
    '%s plays an animation through with its own delays and loop',
    async (effect) => {
      const src = { ...gradient(8, 8, 60, 40), loop: 3 };
      const out = await applyEffect(src, effect);
      expect(out.pages).toBe(60);
      expect(out.delay).toEqual(src.delay);
      expect(out.loop).toBe(3);
      const short = await applyEffect(gradient(8, 8, 3, 70), effect);
      expect(short.pages).toBeGreaterThanOrEqual(3);
      expect(short.pages).toBeLessThanOrEqual(limits.maxFrames);
    },
  );

  it('turns a tall still into fewer, longer frames that the encode budget keeps', async () => {
    const rainbowStill = { frames: 24, delay: 50 };
    const at = (width: number, pageHeight: number, still = rainbowStill) =>
      motionFrames({ width, pageHeight, pages: 1, delay: [0] }, still);
    // Up to 512 x 651 (24 frames within limits.encodePixels), every frame stays.
    expect(at(512, 651).delay).toEqual(Array.from({ length: 24 }, () => 50));
    expect(at(512, 652).source).toHaveLength(23);
    // 512 x 1024: 15 frames of 80 ms, the same 1.2 s.
    const tall = at(512, 1024);
    expect(tall.source).toHaveLength(15);
    expect(tall.delay).toEqual(Array.from({ length: 15 }, () => 80));
    // The tallest page still moves, in 7 frames; an effect asking for fewer keeps its count.
    expect(at(512, limits.maxPageHeight).source).toHaveLength(7);
    expect(at(512, 2048, { frames: 6, delay: 100 }).delay).toEqual(
      Array.from({ length: 6 }, () => 100),
    );
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 512 }),
        fc.integer({ min: 1, max: limits.maxPageHeight }),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 2, max: 20 }).map((cs) => cs * 10),
        (width, pageHeight, frames, delay) => {
          const out = at(width, pageHeight, { frames, delay });
          const count = out.source.length;
          expect(count).toBeLessThanOrEqual(frames);
          expect(count).toBeGreaterThanOrEqual(Math.min(frames, 7));
          // The encode never drops a frame it was given.
          expect(count * width * pageHeight).toBeLessThanOrEqual(limits.encodePixels);
          expect(budgetFrames(width * pageHeight)).toBeGreaterThanOrEqual(count);
          expect(out.delay.reduce((a, b) => a + b, 0)).toBe(frames * delay);
          expect(out.delay.every((d) => d % 10 === 0 && d > 0)).toBe(true);
        },
      ),
    );
  });

  it('fits an animation to the encode budget: sampled when long, repeated whole when short', async () => {
    const rainbowStill = { frames: 24, delay: 50 };
    const anim = (pages: number, width = 512, pageHeight = 1024, loop = 0) => ({
      width,
      pageHeight,
      pages,
      delay: Array.from({ length: pages }, () => 100),
      loop,
    });
    // 512 x 1024: 15 frames fit. Two frames play 7 times over (not 12 times, whose every other
    // frame the encode dropped: frame 1 was never shown)...
    expect(budgetFrames(512 * 1024)).toBe(15);
    expect(motionFrames(anim(2), rainbowStill).source).toEqual(
      Array.from({ length: 14 }, (_, i) => i % 2),
    );
    // ...three in order (dropping every other of 24 played them backwards)...
    expect(motionFrames(anim(3), rainbowStill).source).toEqual(
      Array.from({ length: 15 }, (_, i) => i % 3),
    );
    // ...twelve once, all of them (not half)...
    expect(motionFrames(anim(12), rainbowStill).source).toEqual(
      Array.from({ length: 12 }, (_, i) => i),
    );
    // ...and a long one sampled evenly down to what fits, before the cycles are counted.
    const long = motionFrames(anim(100, 512, 512), rainbowStill);
    expect(long.source).toHaveLength(30);
    expect(long.delay.reduce((a, b) => a + b, 0)).toBe(10_000);
    expect(new Set(long.delay)).toEqual(new Set([300, 400]));
    // one that stops ends on its last frame
    expect(motionFrames(anim(100, 512, 512, 1), rainbowStill).source.at(-1)).toBe(99);
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: limits.maxFrames }),
        fc.integer({ min: 16, max: 512 }),
        fc.integer({ min: 16, max: limits.maxPageHeight }),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 1, max: limits.maxFrames }),
        (pages, width, pageHeight, wanted, frames) => {
          const delay = Array.from({ length: pages }, (_, i) => 20 + (i % 5) * 10);
          const budget = { frames };
          const out = motionFrames(
            { width, pageHeight, pages, delay, loop: 0 },
            { frames: wanted, delay: 50 },
            budget,
          );
          const fit = budgetFrames(width * pageHeight, budget);
          // the encode keeps every frame drawn
          expect(out.source.length).toBeLessThanOrEqual(fit);
          expect(out.delay).toHaveLength(out.source.length);
          const total = delay.reduce((a, b) => a + b, 0);
          const played = out.delay.reduce((a, b) => a + b, 0);
          if (pages > fit) {
            expect(played).toBe(total);
          } else {
            // whole plays of the animation, every frame of it in each, in order
            expect(played % total).toBe(0);
            out.source.forEach((page, i) => {
              expect(page).toBe(i % pages);
            });
          }
        },
      ),
    );
  });

  it('turns a long animation by at most a sixth of a turn a frame, as it shows', async () => {
    // 100 frames of 512 px: 30 kept, and the turns counted over those 30, so a frame never jumps.
    const frames = { width: 512, pageHeight: 512, pages: 100, delay: Array(100).fill(100) };
    const { source, delay } = motionFrames(frames, { frames: 20, delay: 60 });
    const total = delay.reduce((a, b) => a + b, 0);
    const turns = loopCycles(total, 1200, source.length);
    expect(source).toHaveLength(30);
    expect((360 * turns) / source.length).toBeLessThanOrEqual(60);
  });

  it('spreads a loop over whole centiseconds as evenly as it can', async () => {
    expect(spreadDelay(1200, 12)).toEqual(Array.from({ length: 12 }, () => 100));
    expect(spreadDelay(1260, 8)).toEqual([160, 160, 150, 160, 160, 160, 150, 160]);
    await fc.assert(
      fc.property(
        fc.integer({ min: 10, max: 10_000 }),
        fc.integer({ min: 1, max: 100 }),
        (total, count) => {
          const delay = spreadDelay(total, count);
          expect(delay).toHaveLength(count);
          expect(delay.reduce((a, b) => a + b, 0)).toBe(10 * Math.round(total / 10));
          expect(Math.max(...delay) - Math.min(...delay)).toBeLessThanOrEqual(10);
        },
      ),
    );
  });

  it('a tall still keeps its loop length through a moving effect', async () => {
    const out = await applyEffect(flat(64, 1024, [128, 128, 128, 255]), 'rainbow');
    expect(out.pages).toBe(24);
    const tall = { ...flat(1, 1, [0, 0, 0, 255]), width: 512, pageHeight: 2048 };
    tall.data = Buffer.alloc(512 * 2048 * 4, 200);
    const cut = await applyEffect(tall, 'rainbow');
    expect(cut.pages).toBe(7);
    expect(cut.delay.reduce((a, b) => a + b, 0)).toBe(1200);
  });

  it('cycles a slow animation at most once per 6 frames, so it never aliases', async () => {
    expect(loopCycles(1200, 1200, 24)).toBe(1);
    expect(loopCycles(36_000, 1200, 18)).toBe(3);
    expect(loopCycles(100, 1200, 2)).toBe(1);
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 100, max: 5000 }),
        fc.integer({ min: 1, max: limits.maxFrames }),
        (total, period, frames) => {
          const cycles = loopCycles(total, period, frames);
          expect(cycles).toBeGreaterThanOrEqual(1);
          expect(cycles).toBeLessThanOrEqual(Math.max(1, frames / 6));
        },
      ),
    );
    // A slideshow: three 2 s frames, repeated to 18. Fade goes to black every 6 frames, not every
    // frame or two (30 cycles over 18 frames would land on near the same brightness each time).
    const slideshow = flat(4, 4, [200, 200, 200, 255], 3);
    slideshow.delay = [2000, 2000, 2000];
    const out = await applyEffect(slideshow, 'fade');
    expect(out.pages).toBe(18);
    const brightness = Array.from({ length: 18 }, (_, p) => pixelAt(out, p)[0] ?? 0);
    for (const p of [0, 6, 12]) expect(brightness[p]).toBe(200);
    for (const p of [3, 9, 15]) expect(brightness[p]).toBe(0);
  });

  it('zoom starts on the source, closes in and holds the last frame of a still', async () => {
    const src = gradient(40, 30);
    const out = await applyEffect(src, 'zoom');
    expect(out.data.subarray(0, 40 * 30 * 4).equals(src.data)).toBe(true);
    expect(out.delay.at(-1)).toBe(700);
    expect(out.delay.slice(0, -1).every((d) => d === 60)).toBe(true);
    expect(zoomCrop(40, 30, 2.5)).toEqual({ left: 12, top: 9, width: 16, height: 12 });
    expect(zoomCrop(3, 3, 100)).toEqual({ left: 1, top: 1, width: 1, height: 1 });
  });

  it('slide moves the image sideways, wrapping around', async () => {
    const src = gradient(24, 6);
    const out = await applyEffect(src, 'slide');
    // Frame 9 of 18 is half way: 12 px along.
    expect(pixelAt(out, 9, 0, 2)).toEqual(pixelAt(src, 0, 12, 2));
    expect(pixelAt(out, 9, 12, 2)).toEqual(pixelAt(src, 0, 0, 2));
    expect(pixelAt(out, 0, 5, 2)).toEqual(pixelAt(src, 0, 5, 2));
  });

  it('fade goes to black half way and back', async () => {
    const out = await applyEffect(flat(4, 4, [200, 100, 50, 180]), 'fade');
    expect(pixelAt(out, 0)).toEqual([200, 100, 50]);
    expect(pixelAt(out, 8)).toEqual([0, 0, 0]);
    expect(pixelAt(out, 4)[0]).toBeGreaterThan(80);
    expect(pixelAt(out, 4)[0]).toBeLessThan(120);
    expect(alphas(out).every((a) => a === 180)).toBe(true);
  });

  it('bounce keeps a transparent background and the image inside the frame', async () => {
    const out = await applyEffect(flat(20, 20, [10, 200, 30, 255]), 'bounce');
    for (let page = 0; page < out.pages; page++) {
      // The top corners are always clear (the image is 75% of the frame, centred).
      expect(out.data[(page * 400 + 0) * 4 + 3]).toBe(0);
      expect(out.data[(page * 400 + 19) * 4 + 3]).toBe(0);
    }
    // On the ground at the start, in the air half way.
    const bottomRow = (page: number) => out.data[(page * 400 + 19 * 20 + 10) * 4 + 3];
    expect(bottomRow(0)).toBe(255);
    expect(bottomRow(8)).toBe(0);
  });
});

describe('boomerang and jumble', () => {
  it.each(['boomerang', 'jumble'] as const)('%s refuses a still', async (effect) => {
    expect(await rejected(applyEffect(gradient(), effect))).toBe(messages.notAnimated);
  });

  it('boomerang plays forwards then backwards without repeating the ends', async () => {
    const src = gradient(4, 4, 5);
    src.delay = [10, 20, 30, 40, 50];
    const out = await applyEffect(src, 'boomerang');
    expect(out.pages).toBe(8);
    expect(out.delay).toEqual([10, 20, 30, 40, 50, 40, 30, 20]);
    [0, 1, 2, 3, 4, 3, 2, 1].forEach((from, page) => {
      expect(pixelAt(out, page)).toEqual(pixelAt(src, from));
    });
  });

  it('refuses animations too short to show boomerang or jumble', async () => {
    expect(await rejected(applyEffect(gradient(4, 4, 2), 'boomerang'))).toBe(fewFramesMessage(3));
    expect((await applyEffect(gradient(4, 4, 3), 'boomerang')).pages).toBe(4);
    expect(await rejected(applyEffect(gradient(4, 4, 2), 'jumble'))).toBe(fewFramesMessage(4));
    expect(await rejected(applyEffect(gradient(4, 4, 3), 'jumble'))).toBe(fewFramesMessage(4));
    expect((await applyEffect(gradient(4, 4, 4), 'jumble')).pages).toBe(4);
  });

  it('boomerang samples a long animation down to what the encode keeps, turning on its end', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: limits.maxFrames }),
        fc.integer({ min: 16, max: 512 }),
        fc.integer({ min: 16, max: 2048 }),
        fc.integer({ min: 4, max: limits.maxFrames }),
        (pages, width, pageHeight, frames) => {
          const delay = Array.from({ length: pages }, (_, i) => 20 + i);
          const budget = { frames };
          const plan = boomerangPlan({ width, pageHeight, pages, delay }, budget);
          // every frame of it is encoded
          expect(plan.pages.length).toBeLessThanOrEqual(budgetFrames(width * pageHeight, budget));
          expect(plan.pages[0]).toBe(0);
          expect(plan.delay).toHaveLength(plan.pages.length);
          // Forwards it shows the whole animation at its own speed and turns on its last frame.
          const turn = Math.floor(plan.pages.length / 2);
          expect(plan.pages[turn]).toBe(pages - 1);
          const forwards = plan.delay.slice(0, turn + 1);
          expect(forwards.reduce((a, b) => a + b, 0)).toBe(delay.reduce((a, b) => a + b, 0));
          // each frame once, then back without either end
          expect(new Set(plan.pages.slice(0, turn + 1)).size).toBe(turn + 1);
          expect(plan.pages.slice(turn + 1)).toEqual(plan.pages.slice(1, turn).reverse());
        },
      ),
    );
    // 100 frames of 512 px: 30 fit, so 16 are kept and played both ways.
    const plan = boomerangPlan({
      width: 512,
      pageHeight: 512,
      pages: 100,
      delay: Array.from({ length: 100 }, () => 40),
    });
    expect(plan.pages).toHaveLength(30);
    expect(plan.pages[15]).toBe(99);
  });

  it('reverse and jumble keep and copy only the frames the encode budget keeps', async () => {
    const src = gradient(512, 512, 100, 40);
    src.loop = 1;
    const backwards = await applyEffect(src, 'reverse');
    expect(backwards.pages).toBe(30);
    expect(backwards.data.length).toBe(30 * 512 * 512 * 4);
    expect(backwards.delay.reduce((a, b) => a + b, 0)).toBe(4000);
    // the last frame first; one that stops ends on the first
    expect(pixelAt(backwards, 0)).toEqual(pixelAt(src, 99));
    expect(pixelAt(backwards, 29)).toEqual(pixelAt(src, 0));
    const jumbled = await applyEffect(src, 'jumble');
    expect(jumbled.pages).toBe(30);
    expect(jumbled.data.length).toBe(30 * 512 * 512 * 4);
    expect(jumbled.delay.reduce((a, b) => a + b, 0)).toBe(4000);
    const boomed = await applyEffect(src, 'boomerang');
    expect(boomed.pages).toBe(30);
    expect(pixelAt(boomed, 15)).toEqual(pixelAt(src, 99));
  });

  it('jumble shuffles every frame once, never looping as the original, the same every time', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 4, max: limits.maxSourcePages }), (count) => {
        const order = jumbleOrder(count);
        expect([...order].sort((a, b) => a - b)).toEqual(
          Array.from({ length: count }, (_, i) => i),
        );
        // Not the original order, nor a shift of it (which loops the same).
        const first = order[0] ?? 0;
        expect(order.some((page, i) => page !== (first + i) % count)).toBe(true);
        expect(jumbleOrder(count)).toEqual(order);
      }),
    );
    const src = gradient(4, 4, 6);
    src.delay = [10, 20, 30, 40, 50, 60];
    const out = await applyEffect(src, 'jumble');
    const order = jumbleOrder(6);
    expect(out.delay).toEqual(order.map((page) => src.delay[page]));
    order.forEach((from, page) => {
      expect(pixelAt(out, page)).toEqual(pixelAt(src, from));
    });
  });
});
