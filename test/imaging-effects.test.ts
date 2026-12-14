import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  applyCaption,
  applyEffect,
  applyMeme,
  applyMotivate,
  applyPetpet,
  captionBarHeight,
  decodeFrames,
  effectInfo,
  effectNames,
  type Frames,
  type ImageOperation,
  ImagingError,
  isEffectName,
  limits,
  messages,
  noMentionNames,
  petpetBox,
  petpetCycle,
  petpetSqueeze,
  petpetTimeline,
  renderImage,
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

describe('effect list', () => {
  it('has a label and description for every effect and fits a slash choice list', () => {
    expect(effectNames.length).toBeLessThanOrEqual(25);
    for (const name of effectNames) {
      expect(isEffectName(name)).toBe(true);
      expect(effectInfo[name].label.length).toBeGreaterThan(0);
      expect(effectInfo[name].label.length).toBeLessThanOrEqual(100);
      expect(effectInfo[name].description.length).toBeGreaterThan(0);
    }
    expect(isEffectName('nope')).toBe(false);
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
  it('squeezes from rest to fully pressed and back over one cycle', () => {
    expect(petpetSqueeze(0)).toBeCloseTo(0);
    expect(petpetSqueeze(petpetCycle.frames / 2)).toBeCloseTo(1);
    for (let k = 0; k < petpetCycle.frames; k++) {
      const box = petpetBox(256, petpetSqueeze(k));
      expect(box.top + box.height).toBe(256);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.left + box.width).toBeLessThanOrEqual(256);
    }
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

  it('draws a square looping animation with a transparent background', async () => {
    const out = await applyPetpet(gradient(), 64);
    expect([out.width, out.pageHeight, out.pages, out.loop]).toEqual([64, 64, 10, 0]);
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
    const needsAnimation = ['reverse', 'speed', 'slow', 'freeze'].includes(name);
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
    if (needsAnimation) expect(meta.pages).toBe(4);
    if (name === 'freeze') expect(meta.loop).toBe(1);
  });
});
