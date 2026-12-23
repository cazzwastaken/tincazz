import * as fc from 'fast-check';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  applyCaption,
  applyEffect,
  applyMeme,
  applyMotivate,
  applyPetpet,
  blendOver,
  captionBarHeight,
  cartoonBox,
  cartoonCycle,
  cartoonSqueeze,
  cropCentre,
  decodeFrames,
  defineEffect,
  effectFamilies,
  effectInfo,
  effectNames,
  effectNeedsAnimation,
  effectParam,
  effectRegistry,
  effectUpscales,
  type Frames,
  fullBudget,
  type ImageOperation,
  ImagingError,
  isEffectName,
  limits,
  messages,
  motionLoop,
  motivateDecodeBudget,
  motivateLayout,
  motivatePhotoWidth,
  noMentionNames,
  parseColour,
  petpetCycle,
  petpetFrame,
  petpetSize,
  petpetTimeline,
  renderImage,
  rungOutputWidth,
  sanitizeTopBottom,
} from '../src/features/imaging/index.js';
import { makeGif, makePng, pixelAt } from './support/images.js';

/** A still whose pixels all differ: red runs along x, green along y, blue is fixed. */
function gradient(width = 16, height = 12, pages = 1, delay = 100): Frames {
  const data = Buffer.alloc(width * height * 4 * pages);
  for (let page = 0; page < pages; page++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = ((page * height + y) * width + x) * 4;
        data[i] = x * 15;
        data[i + 1] = y * 20;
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

const alphaAt = (frames: Frames, page: number, x: number, y: number) =>
  frames.data[((page * frames.pageHeight + y) * frames.width + x) * 4 + 3];

async function rejected(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ImagingError);
  return (error as ImagingError).message;
}

describe('effect registry', () => {
  it('has a valid name, label, description and family for every effect', () => {
    expect(new Set(effectNames).size).toBe(effectNames.length);
    for (const name of effectNames) {
      expect(isEffectName(name)).toBe(true);
      // A prefix alias and a help alias: one lower-case word.
      expect(name).toMatch(/^[a-z]{2,20}$/);
      const { label, description, family } = effectRegistry[name];
      expect(effectInfo[name]).toBe(effectRegistry[name]);
      expect(label.length).toBeGreaterThan(0);
      // The autocomplete name is the label and its family label.
      expect(`${label} · ${effectFamilies[family]}`.length).toBeLessThanOrEqual(100);
      expect(description.length).toBeGreaterThan(0);
      expect(Object.hasOwn(effectFamilies, family)).toBe(true);
    }
    expect(isEffectName('nope')).toBe(false);
    expect(isEffectName('constructor')).toBe(false);
    expect(isEffectName('DEEPFRY')).toBe(false);
  });

  it('never marks an effect that needs an animation frame-wise', () => {
    // Frames are dropped before a frame-wise effect runs: one that needs several could be left
    // with too few, and one that retimes or reorders frames reads them all.
    for (const name of effectNames) {
      const { frameWise, needsAnimation, minFrames, sampling } = effectRegistry[name];
      if (!frameWise) continue;
      expect(needsAnimation, name).toBe(false);
      expect(minFrames, name).toBe(1);
      expect(sampling, name).toEqual({});
    }
  });

  it('lists the effects grouped by family, in family order', () => {
    const order = Object.keys(effectFamilies);
    const ranks = effectNames.map((name) => order.indexOf(effectRegistry[name].family));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it('declares only parameters with a valid default and range', () => {
    for (const name of effectNames) {
      const param = effectParam(name);
      if (!param) continue;
      if (param.kind === 'colour') {
        expect(parseColour(param.default), name).toBeDefined();
        continue;
      }
      expect(Number.isInteger(param.min) && Number.isInteger(param.max), name).toBe(true);
      expect(param.min, name).toBeLessThanOrEqual(param.default);
      expect(param.default, name).toBeLessThanOrEqual(param.max);
      expect(param.name, name).toMatch(/^[a-z]+$/);
      for (const n of param.suggestions ?? []) {
        expect(Number.isInteger(n) && n >= param.min && n <= param.max, name).toBe(true);
      }
    }
  });

  it('an effect that needs an animation refuses a still image', async () => {
    const needing = effectNames.filter((name) => effectNeedsAnimation(name));
    expect(needing).toEqual(expect.arrayContaining(['reverse', 'speed', 'slow', 'freeze']));
    for (const name of needing) {
      expect(await rejected(applyEffect(gradient(), name)), name).toBe(messages.notAnimated);
    }
  });

  it('retiming and cropping effects keep the source size; the others upscale', () => {
    for (const name of ['reverse', 'speed', 'slow', 'freeze', 'uncaption'] as const) {
      expect(effectUpscales(name), name).toBe(false);
    }
    expect(effectUpscales('deepfry')).toBe(true);
    expect(effectUpscales('tint')).toBe(true);
  });

  it('defineEffect passes the default value, or the given one, to the implementation', async () => {
    const seen: unknown[] = [];
    const colourful = defineEffect({
      label: 'Test',
      description: 'Test.',
      family: 'colour',
      param: { kind: 'colour', default: '#102030' },
      apply: (frames, { value }) => {
        seen.push(value);
        return frames;
      },
    });
    const counted = defineEffect({
      label: 'Test',
      description: 'Test.',
      family: 'shape',
      param: { kind: 'integer', name: 'count', min: 1, max: 9, default: 3 },
      apply: (frames, { value }) => {
        seen.push(value);
        return frames;
      },
    });
    const context = { signal: undefined, maxWidth: 512, budget: fullBudget };
    await colourful.apply(gradient(), undefined, context);
    await colourful.apply(gradient(), { kind: 'colour', rgb: { r: 1, g: 2, b: 3 } }, context);
    await counted.apply(gradient(), undefined, context);
    await counted.apply(gradient(), { kind: 'integer', amount: 7 }, context);
    expect(seen).toEqual([{ r: 16, g: 32, b: 48 }, { r: 1, g: 2, b: 3 }, 3, 7]);
    await expect(
      counted.apply(gradient(), { kind: 'colour', rgb: { r: 1, g: 2, b: 3 } }, context),
    ).rejects.toThrow('expected a value of kind integer');
    await expect(
      applyEffect(gradient(), 'invert', { value: { kind: 'integer', amount: 1 } }),
    ).rejects.toThrow('takes no value');
  });
});

describe('pixel effects', () => {
  it('haah and waaw mirror one half onto the other exactly', async () => {
    const src = gradient();
    const haah = await applyEffect(src, 'haah');
    const waaw = await applyEffect(src, 'waaw');
    for (let y = 0; y < src.pageHeight; y++) {
      for (let x = 0; x < src.width / 2; x++) {
        const mirror = src.width - 1 - x;
        expect(pixelAt(haah, 0, mirror, y)).toEqual(pixelAt(src, 0, x, y));
        expect(pixelAt(haah, 0, x, y)).toEqual(pixelAt(src, 0, x, y));
        expect(pixelAt(waaw, 0, x, y)).toEqual(pixelAt(src, 0, mirror, y));
      }
    }
  });

  it('woow and hooh mirror one half onto the other on every frame', async () => {
    const src = gradient(8, 10, 3, 50);
    const woow = await applyEffect(src, 'woow');
    const hooh = await applyEffect(src, 'hooh');
    for (let page = 0; page < src.pages; page++) {
      for (let y = 0; y < src.pageHeight / 2; y++) {
        const mirror = src.pageHeight - 1 - y;
        expect(pixelAt(woow, page, 3, mirror)).toEqual(pixelAt(src, page, 3, y));
        expect(pixelAt(hooh, page, 3, y)).toEqual(pixelAt(src, page, 3, mirror));
      }
    }
    expect(woow.delay).toEqual(src.delay);
  });

  it('invert twice gives the source back and keeps alpha', async () => {
    const src = gradient();
    src.data[3] = 77;
    const once = await applyEffect(src, 'invert');
    expect(pixelAt(once, 0, 2, 3)).toEqual(pixelAt(src, 0, 2, 3).map((c) => 255 - c));
    expect(once.data[3]).toBe(77);
    expect((await applyEffect(once, 'invert')).data.equals(src.data)).toBe(true);
  });

  it('greyscale makes every channel equal', async () => {
    const out = await applyEffect(gradient(), 'greyscale');
    for (let i = 0; i < out.data.length; i += 4) {
      expect(out.data[i]).toBe(out.data[i + 1]);
      expect(out.data[i + 1]).toBe(out.data[i + 2]);
    }
  });

  it('pixelate fills blocks with one colour', async () => {
    const out = await applyEffect(gradient(64, 64), 'pixelate');
    // 64 / 32 = 2 px blocks
    expect(pixelAt(out, 0, 0, 0)).toEqual(pixelAt(out, 0, 1, 1));
    expect(pixelAt(out, 0, 0, 0)).not.toEqual(pixelAt(out, 0, 2, 0));
  });

  it('pixelate and blur default to their old output, and take a value', async () => {
    // The parameters before values existed: blocks a 32nd of the width (at least 2 px), each the
    // rounded average of its pixels, and a blur of sigma max(2, width / 80).
    const oldPixelate = (frames: Frames) => {
      const { width, pageHeight } = frames;
      const block = Math.max(2, Math.round(width / 32));
      const data = Buffer.alloc(frames.data.length);
      for (let page = 0; page < frames.pages; page++) {
        const base = page * width * pageHeight * 4;
        for (let by = 0; by < pageHeight; by += block) {
          for (let bx = 0; bx < width; bx += block) {
            const ys = Math.min(pageHeight, by + block);
            const xs = Math.min(width, bx + block);
            for (let c = 0; c < 4; c++) {
              let sum = 0;
              for (let y = by; y < ys; y++)
                for (let x = bx; x < xs; x++)
                  sum += frames.data[base + (y * width + x) * 4 + c] ?? 0;
              const avg = Math.round(sum / ((ys - by) * (xs - bx)));
              for (let y = by; y < ys; y++)
                for (let x = bx; x < xs; x++) data[base + (y * width + x) * 4 + c] = avg;
            }
          }
        }
      }
      return data;
    };
    const oldBlur = async (frames: Frames) => {
      const bytes = frames.width * frames.pageHeight * 4;
      const pages = await Promise.all(
        Array.from({ length: frames.pages }, (_, page) =>
          sharp(frames.data.subarray(page * bytes, (page + 1) * bytes), {
            raw: { width: frames.width, height: frames.pageHeight, channels: 4 },
          })
            .blur(Math.max(2, frames.width / 80))
            .raw()
            .toBuffer(),
        ),
      );
      return Buffer.concat(pages);
    };
    // 64 wide is on both floors; 200 and 320 are past them (6 and 10 px blocks, sigma 2.5 and 4).
    for (const [width, height] of [
      [64, 48],
      [200, 30],
      [320, 24],
    ] as const) {
      const frames = gradient(width, height, 2);
      expect((await applyEffect(frames, 'pixelate')).data.equals(oldPixelate(frames))).toBe(true);
      expect((await applyEffect(frames, 'blur')).data.equals(await oldBlur(frames))).toBe(true);
    }
    const src = gradient(64, 48, 2);
    // 64 / 8 = 8 px blocks
    const chunky = await applyEffect(src, 'pixelate', { value: { kind: 'integer', amount: 8 } });
    expect(pixelAt(chunky, 0, 0, 0)).toEqual(pixelAt(chunky, 0, 7, 7));
    expect(pixelAt(chunky, 0, 0, 0)).not.toEqual(pixelAt(chunky, 0, 8, 0));
    const soft = await applyEffect(src, 'blur', { value: { kind: 'integer', amount: 1 } });
    const hard = await applyEffect(src, 'blur', { value: { kind: 'integer', amount: 10 } });
    expect(soft.data.equals(hard.data)).toBe(false);
  });

  it('pixelate gives the event loop a turn between pages', async () => {
    let ran = false;
    setImmediate(() => {
      ran = true;
    });
    await applyEffect(gradient(16, 12, 3), 'pixelate');
    expect(ran).toBe(true);
  });

  it('circle crops to the centred square with transparent corners', async () => {
    const out = await applyEffect(gradient(20, 10), 'circle');
    expect([out.width, out.pageHeight]).toEqual([10, 10]);
    expect(alphaAt(out, 0, 0, 0)).toBe(0);
    expect(alphaAt(out, 0, 9, 9)).toBe(0);
    expect(alphaAt(out, 0, 5, 5)).toBe(255);
    expect(pixelAt(out, 0, 5, 5)).toEqual(pixelAt(gradient(20, 10), 0, 10, 5));
  });

  it.each(['deepfry', 'jpeg', 'blur'] as const)('%s keeps size, timing and alpha', async (e) => {
    const src = gradient(32, 24, 2, 80);
    src.data[3] = 0;
    const out = await applyEffect(src, e);
    expect([out.width, out.pageHeight, out.pages]).toEqual([32, 24, 2]);
    expect(out.delay).toEqual([80, 80]);
    if (e !== 'blur') expect(out.data[3]).toBe(0);
    expect(out.data.equals(src.data)).toBe(false);
  });
});

describe('motion effects', () => {
  it.each([
    ['spin', 20],
    ['shake', 12],
  ] as const)('%s turns a still into %i frames of the same size', async (e, pages) => {
    const out = await applyEffect(gradient(), e);
    expect(out.pages).toBe(pages);
    expect(out.delay).toHaveLength(pages);
    expect([out.width, out.pageHeight]).toEqual([16, 12]);
    expect(out.data.length).toBe(16 * 12 * 4 * pages);
  });

  it('spin and shake on an animation stay within the frame limit', async () => {
    const src = gradient(8, 8, 60, 40);
    for (const e of ['spin', 'shake'] as const) {
      const out = await applyEffect(src, e);
      expect(out.pages).toBeGreaterThanOrEqual(60);
      expect(out.pages).toBeLessThanOrEqual(limits.maxFrames);
    }
  });

  it('shake is the same every time', async () => {
    const a = await applyEffect(gradient(), 'shake');
    const b = await applyEffect(gradient(), 'shake');
    expect(a.data.equals(b.data)).toBe(true);
  });
});

describe('timing effects', () => {
  it.each(['reverse', 'speed', 'slow', 'freeze'] as const)('%s refuses a still', async (e) => {
    expect(await rejected(applyEffect(gradient(), e))).toBe(messages.notAnimated);
  });

  it('reverse plays the frames and delays backwards', async () => {
    const src = gradient(4, 4, 3);
    src.delay = [10, 20, 30];
    const out = await applyEffect(src, 'reverse');
    expect(out.delay).toEqual([30, 20, 10]);
    expect(pixelAt(out, 0)).toEqual(pixelAt(src, 2));
    expect(pixelAt(out, 2)).toEqual(pixelAt(src, 0));
  });

  it('speed halves delays but never goes under 20 ms', async () => {
    const src = gradient(4, 4, 3);
    src.delay = [100, 30, 500];
    expect((await applyEffect(src, 'speed')).delay).toEqual([50, 20, 250]);
  });

  it('speed drops every other frame once every delay is at the floor', async () => {
    const src = gradient(4, 4, 5, 20);
    const out = await applyEffect(src, 'speed');
    expect(out.pages).toBe(3);
    expect(pixelAt(out, 1)).toEqual(pixelAt(src, 2));
    // one that stops still ends on its last frame
    const once = gradient(4, 4, 6, 20);
    once.loop = 1;
    const fast = await applyEffect(once, 'speed');
    expect(fast.pages).toBe(3);
    expect(pixelAt(fast, 0)).toEqual(pixelAt(once, 0));
    expect(pixelAt(fast, 2)).toEqual(pixelAt(once, 5));
  });

  it('slow doubles delays up to a second, freeze plays once', async () => {
    const src = gradient(4, 4, 3);
    src.delay = [100, 700, 1500];
    expect((await applyEffect(src, 'slow')).delay).toEqual([200, 1000, 1500]);
    expect((await applyEffect(src, 'freeze')).loop).toBe(1);
  });
});

describe('uncaption', () => {
  it('cuts off a caption bar made by /caption', async () => {
    const src = await decodeFrames(await makePng({ width: 256, height: 200 }), { maxWidth: 256 });
    const captioned = await applyCaption(src, 'remove me');
    expect(captionBarHeight(captioned)).toBe(captioned.pageHeight - src.pageHeight);
    const out = await applyEffect(captioned, 'uncaption');
    expect([out.width, out.pageHeight]).toEqual([src.width, src.pageHeight]);
    expect(pixelAt(out, 0, 5, 5)).toEqual(pixelAt(src, 0, 5, 5));
  });

  it('refuses an image without a caption bar', async () => {
    expect(await rejected(applyEffect(gradient(), 'uncaption'))).toBe(messages.noCaptionBar);
    const white = gradient();
    white.data.fill(255);
    expect(await rejected(applyEffect(white, 'uncaption'))).toBe(messages.noCaptionBar);
  });
});

describe('petpet', () => {
  it('presses the image down and wider mid-pat, with the hand lowered onto it', () => {
    const frames = Array.from({ length: petpetCycle.frames }, (_, k) => petpetFrame(112, k));
    // The benisland generator's frames, at the sheet's own 112 px.
    expect(frames.map((f) => f.box)).toEqual([
      { left: 14, top: 20, width: 98, height: 98 },
      { left: 12, top: 33, width: 102, height: 84 },
      { left: 8, top: 40, width: 111, height: 78 },
      { left: 10, top: 33, width: 102, height: 84 },
      { left: 12, top: 20, width: 98, height: 98 },
    ]);
    expect(frames.map((f) => f.handTop)).toEqual([0, 4, 9, 4, 0]);
    // Scaled with the canvas.
    expect(petpetFrame(224, 2)).toEqual({
      box: { left: 16, top: 80, width: 222, height: 156 },
      handTop: 18,
    });
  });

  it('plays an animation through in whole cycles within the frame limit', () => {
    expect(petpetTimeline([])).toHaveLength(petpetCycle.frames);
    const long = petpetTimeline(Array.from({ length: 300 }, () => 100));
    expect(long.length % petpetCycle.frames).toBe(0);
    expect(long.length).toBeLessThanOrEqual(limits.maxFrames);
    const short = petpetTimeline([60, 60, 60]);
    expect(short).toHaveLength(petpetCycle.frames);
    expect(short.slice(0, 4)).toEqual([0, 1, 2, 0]);
  });

  it('the cartoon hand squeezes from rest to fully pressed and back over its cycle', () => {
    expect(cartoonSqueeze(0)).toBeCloseTo(0);
    expect(cartoonSqueeze(cartoonCycle.frames / 2)).toBeCloseTo(1);
    for (let k = 0; k < cartoonCycle.frames; k++) {
      const box = cartoonBox(256, cartoonSqueeze(k));
      expect(box.top + box.height).toBe(256);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.left + box.width).toBeLessThanOrEqual(256);
    }
    const short = petpetTimeline([60, 60, 60], cartoonCycle);
    expect(short).toHaveLength(cartoonCycle.frames);
  });

  it('draws the cartoon hand in its own cycle, unlike the classic one', async () => {
    const cartoon = await applyPetpet(gradient(), 64, undefined, 'cartoon');
    expect([cartoon.pages, cartoon.delay[0]]).toEqual([cartoonCycle.frames, cartoonCycle.delay]);
    const classic = await applyPetpet(gradient(), 64);
    expect(
      cartoon.data.subarray(0, 64 * 64 * 4).equals(classic.data.subarray(0, 64 * 64 * 4)),
    ).toBe(false);
  });

  it('draws a square looping animation with a transparent background', async () => {
    const out = await applyPetpet(gradient(), 64);
    expect([out.width, out.pageHeight, out.pages, out.loop]).toEqual([64, 64, 5, 0]);
    expect(alphaAt(out, 0, 63, 0)).toBe(0);
    expect(alphaAt(out, 0, 40, 60)).toBe(255);
  });
});

describe('meme and motivate', () => {
  it('meme draws text over the image without resizing it', async () => {
    const src = gradient(128, 96);
    const out = await applyMeme(src, 'TOP', 'BOTTOM');
    expect([out.width, out.pageHeight]).toEqual([128, 96]);
    expect(out.data.equals(src.data)).toBe(false);
  });

  it('motivate puts the image on a taller black poster', async () => {
    const out = await applyMotivate(gradient(128, 96), 'Title', 'line');
    expect(out.pageHeight).toBeGreaterThan(96);
    expect(pixelAt(out, 0, 1, 1)).toEqual([0, 0, 0]);
  });

  it('motivate keeps the poster, margins included, within the rung', async () => {
    for (const rung of [512, 384, 256, 40, 25]) {
      const photo = motivatePhotoWidth(rung);
      expect(photo + 2 * motivateLayout(photo).margin, `${rung}`).toBeLessThanOrEqual(rung);
    }
    // 427 px of photo made a 513 px poster at the 512 rung
    const out = await applyMotivate(gradient(motivatePhotoWidth(512), 300), 'Title', 'line');
    expect(out.width).toBeLessThanOrEqual(512);
    expect(out.width).toBeGreaterThanOrEqual(505);
  });

  it('sanitizeTopBottom refuses empty text and text over the caption limit', () => {
    expect(sanitizeTopBottom({ top: ' hi ', bottom: '' }, noMentionNames)).toEqual({
      top: 'hi',
      bottom: '',
    });
    expect(sanitizeTopBottom({ top: '', bottom: 'b' }, noMentionNames).bottom).toBe('b');
    expect(() => sanitizeTopBottom({ top: '', bottom: '' }, noMentionNames)).toThrow(
      messages.emptyCaption,
    );
    expect(() =>
      sanitizeTopBottom({ top: '', bottom: 'b' }, noMentionNames, { requireTop: true }),
    ).toThrow(messages.emptyCaption);
    expect(() =>
      sanitizeTopBottom({ top: 'x'.repeat(limits.captionChars + 1), bottom: '' }, noMentionNames),
    ).toThrow(messages.captionTooLongChars);
  });
});

describe('renderImage with the new operations', () => {
  const still = makePng({ width: 120, height: 90 });
  const animated = makeGif({ width: 60, height: 40, frames: 4, delay: 100, loop: 0 });

  const cases: [string, ImageOperation][] = [
    ...effectNames.map((effect): [string, ImageOperation] => [effect, { kind: 'effect', effect }]),
    ['meme', { kind: 'meme', top: 'top', bottom: 'bottom' }],
    ['motivate', { kind: 'motivate', top: 'title', bottom: '' }],
    ['petpet', { kind: 'petpet' }],
  ];

  it.each(cases)('%s produces a valid GIF under the size limit', async (name, op) => {
    const needsAnimation = isEffectName(name) && effectNeedsAnimation(name);
    const input =
      name === 'uncaption'
        ? (await renderImage(await still, { kind: 'caption', text: 'bar' })).gif
        : needsAnimation
          ? await animated
          : await still;
    const result = await renderImage(input, op);
    expect(result.gif.length).toBeLessThanOrEqual(limits.outputBytes);
    const meta = await sharp(result.gif, { animated: true }).metadata();
    expect(meta.format).toBe('gif');
    expect(meta.width).toBe(result.width);
    // A boomerang of 4 frames plays 0 1 2 3 2 1.
    if (needsAnimation) expect(meta.pages).toBe(name === 'boomerang' ? 6 : 4);
    if (name === 'freeze') expect(meta.loop).toBe(1);
  });
});

describe('review fixes', () => {
  it('cropCentre centres a raster smaller than its canvas instead of pinning it to a corner', () => {
    const raster = { data: Buffer.alloc(4 * 4 * 4, 255), width: 4, height: 4 };
    const out = cropCentre(raster, 8, 6);
    const alpha = (x: number, y: number) => out[(y * 8 + x) * 4 + 3];
    expect(alpha(0, 0)).toBe(0);
    expect(alpha(1, 3)).toBe(0);
    expect(alpha(2, 1)).toBe(255);
    expect(alpha(5, 4)).toBe(255);
    expect(alpha(6, 3)).toBe(0);
    expect(alpha(3, 5)).toBe(0);
  });

  it('spin keeps a wide image centred at a quarter turn', async () => {
    // 20 frames over 1200 ms is one turn, so frame 5 is at 90°.
    const out = await applyEffect(gradient(32, 16), 'spin');
    expect(alphaAt(out, 5, 2, 8)).toBe(0);
    expect(alphaAt(out, 5, 16, 8)).toBe(255);
    expect(alphaAt(out, 5, 29, 8)).toBe(0);
  });

  it('spin turns a slideshow at most once per 6 frames, so it never aliases', async () => {
    // Three 2 s frames, repeated to 21: 35 turns by time would step 240° a frame. Capped at 3
    // turns, frames 0, 7 and 14 are upright and the ones between are turned.
    const out = await applyEffect(gradient(32, 16, 3, 2000), 'spin');
    expect(out.pages).toBe(21);
    for (const page of [0, 7, 14]) expect(alphaAt(out, page, 0, 0)).toBe(255);
    for (const page of [1, 3, 8, 10]) expect(alphaAt(out, page, 0, 0)).toBe(0);
  });

  it('spin and shake loop forever on a still that said play once; animations keep their count', async () => {
    for (const e of ['spin', 'shake'] as const) {
      expect((await applyEffect({ ...gradient(), loop: 1 }, e)).loop).toBe(0);
      expect((await applyEffect({ ...gradient(8, 8, 4), loop: 3 }, e)).loop).toBe(3);
    }
    expect(motionLoop({ pages: 1, loop: 1 })).toBe(0);
  });

  it('blendOver matches a pixel-by-pixel blend on any mix of alpha', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom(0, 128, 255, 255, 255), { minLength: 12, maxLength: 12 }),
        fc.integer({ min: -2, max: 3 }),
        fc.integer({ min: -2, max: 3 }),
        (alphas, left, top) => {
          const src = { data: Buffer.alloc(4 * 3 * 4), width: 4, height: 3 };
          alphas.forEach((a, i) => {
            src.data.fill(i * 20 + 1, i * 4, i * 4 + 3);
            src.data[i * 4 + 3] = a;
          });
          const page = { width: 5, height: 4 };
          const base = Buffer.alloc(5 * 4 * 4);
          for (let i = 0; i < base.length; i++) base[i] = (i * 37) % 256;
          const fast = Buffer.from(base);
          blendOver(fast, page, src, left, top);
          const slow = Buffer.from(base);
          for (let y = 0; y < src.height; y++) {
            for (let x = 0; x < src.width; x++) {
              const one = {
                data: src.data.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4),
                width: 1,
                height: 1,
              };
              blendOver(slow, page, one, left + x, top + y);
            }
          }
          expect(fast.equals(slow)).toBe(true);
        },
      ),
    );
  });

  it('a decode budget scales the page height and strip limits', async () => {
    const tall = await makePng({ width: 100, height: 4000 });
    const full = await decodeFrames(tall, { maxWidth: 512, upscale: true });
    const poster = await decodeFrames(tall, {
      maxWidth: 512,
      upscale: true,
      budget: motivateDecodeBudget,
    });
    expect(full.pageHeight).toBeLessThanOrEqual(limits.maxPageHeight);
    expect(poster.pageHeight).toBeLessThanOrEqual(
      Math.ceil(limits.maxPageHeight * motivateDecodeBudget),
    );
    expect(poster.pageHeight).toBeLessThan(full.pageHeight);
  });

  it('a motivate poster of the tallest photo stays within the page height limit', async () => {
    const tall = await makePng({ width: 100, height: 4000 });
    const result = await renderImage(tall, { kind: 'motivate', top: 'Title', bottom: 'a line' });
    const meta = await sharp(result.gif, { animated: true }).metadata();
    expect(meta.pageHeight ?? meta.height).toBeLessThanOrEqual(limits.maxPageHeight);
  });

  it('rung width prediction never overestimates an op whose output follows the rung', () => {
    // petpet: the canvas is half the rung, so 512 -> 256 predicts 192 at 384, not 256.
    const measured = { bytes: 12_000_000, width: petpetSize(512) };
    for (const rung of [512, 384, 256]) {
      expect(rungOutputWidth(rung, measured, 512, true)).toBeLessThanOrEqual(petpetSize(rung));
    }
    expect(rungOutputWidth(384, measured, 512, true)).toBe(192);
    // A plain conversion of a narrow source keeps its width.
    expect(rungOutputWidth(384, { bytes: 1, width: 300 }, 512, false)).toBe(300);
    expect(rungOutputWidth(256, { bytes: 1, width: 300 }, 512, false)).toBe(256);
  });
});
