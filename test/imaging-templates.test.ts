import * as fc from 'fast-check';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { leadingPages } from '../src/features/imaging/decode.js';
import {
  applyTemplate,
  budgetFrames,
  decodeFrames,
  defaultBounty,
  defaultEpitaph,
  type Frames,
  formatBounty,
  frameStyles,
  fullBudget,
  type ImageOperation,
  limits,
  renderImage,
  renderRung,
  rewardText,
  ripYears,
  rungOutputWidth,
  stockImageId,
  type TemplateOp,
  templateDecodeOptions,
  templateFileName,
  tickTimeline,
  triggeredCycle,
  triggeredSize,
  tvBarrel,
  wantedAnimatedScale,
  watermarkStripHeight,
  watermarkStyles,
} from '../src/features/imaging/index.js';
import {
  ensureTemplateFonts,
  framePhoto,
  photoDecode,
} from '../src/features/imaging/templates/draw.js';
import { placardText } from '../src/features/imaging/templates/painting.js';
import { displayMarkup, fitName, lineAdvance } from '../src/features/imaging/templates/paper.js';
import { stackTops } from '../src/features/imaging/templates/rip.js';
import { makeGif, makePng } from './support/images.js';

/** A still RGBA gradient, opaque unless `alpha`. */
function gradient(width = 64, height = 48, pages = 1, alpha = false): Frames {
  const data = Buffer.alloc(width * height * 4 * pages);
  for (let p = 0; p < pages; p++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = ((p * height + y) * width + x) * 4;
        data[i] = (x * 4 + p * 10) % 256;
        data[i + 1] = (y * 5) % 256;
        data[i + 2] = 128;
        data[i + 3] = alpha && x < width / 2 ? 0 : 255;
      }
    }
  }
  return {
    data,
    width,
    pageHeight: height,
    pages,
    delay: Array.from({ length: pages }, () => (pages > 1 ? 50 : 0)),
    loop: 0,
  };
}

const pixel = (frames: Frames, page: number, x: number, y: number) => {
  const i = ((page * frames.pageHeight + y) * frames.width + x) * 4;
  return [...frames.data.subarray(i, i + 4)];
};

const templates: [string, TemplateOp][] = [
  ['triggered', { kind: 'triggered' }],
  ['wanted', { kind: 'wanted', name: 'Somebody', reward: '$5,000' }],
  ['jail', { kind: 'jail' }],
  ['rip', { kind: 'rip', name: 'Somebody', years: '2019 – 2026', epitaph: 'gg' }],
  ...watermarkStyles.map((style): [string, TemplateOp] => [
    `watermark ${style}`,
    { kind: 'watermark', style },
  ]),
  ...frameStyles.map((style): [string, TemplateOp] => [
    `frame ${style}`,
    { kind: 'frame', style, caption: 'a caption' },
  ]),
];

/** Decode `input` for `op` at a rung and draw the template, as `renderImage` does. */
async function draw(input: Buffer, op: TemplateOp, rung = 512): Promise<Frames> {
  const decoded = await decodeFrames(input, templateDecodeOptions(op, rung));
  return applyTemplate(decoded, op, rung);
}

describe('template timelines and frame budgets', () => {
  it('a still shakes for one cycle; an animation plays through within the cap', () => {
    const still = tickTimeline([], 20, 10);
    expect(still.source).toEqual(Array.from({ length: 10 }, () => 0));
    expect(still.delay.every((d) => d === 20)).toBe(true);
    const long = tickTimeline(
      Array.from({ length: 100 }, () => 40),
      20,
      10,
      50,
    );
    expect(long.source.length).toBeLessThanOrEqual(50);
    // 4 s of animation at 80 ms per frame
    expect(long.delay[0]).toBe(80);
    expect(long.source[1]).toBe(2);
    const short = tickTimeline([20, 20], 20, 10);
    expect(short.source).toEqual([0, 1, 0, 1, 0, 1, 0, 1, 0, 1]);
  });

  it('with a tick limit, a long animation plays its start smoothly', () => {
    const long = tickTimeline(
      Array.from({ length: 250 }, () => 40),
      20,
      10,
      50,
      40,
    );
    expect(long.source).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(long.delay.every((d) => d === 40)).toBe(true);
    const short = tickTimeline(
      Array.from({ length: 20 }, () => 50),
      20,
      10,
      50,
      40,
    );
    expect(short.delay.reduce((a, b) => a + b, 0)).toBe(1000);
  });

  it('keeps every source page in range and the length about the same', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 10, max: 2000 }), { minLength: 2, maxLength: 120 }),
        fc.integer({ min: 1, max: 100 }),
        (delays, cap) => {
          const { source, delay } = tickTimeline(delays, 20, 10, cap);
          expect(source.length).toBeGreaterThan(0);
          expect(source.length).toBeLessThanOrEqual(Math.min(cap, limits.maxFrames));
          for (const page of source) expect(page).toBeLessThan(delays.length);
          expect(delay.every((d) => d >= 20)).toBe(true);
        },
      ),
    );
  });

  it('never plays more frames than the budget allows, a still included', () => {
    expect(tickTimeline([], 20, 10, 4).source).toHaveLength(4);
    expect(tickTimeline([100, 100, 100], 20, 10, 6).source).toHaveLength(6);
  });
});

describe('wanted rewards', () => {
  it('gives each user the same two-figure bounty every time', async () => {
    const a = defaultBounty('123456789012345678');
    expect(defaultBounty('123456789012345678')).toBe(a);
    expect(defaultBounty('123456789012345679')).not.toBe(a);
    await fc.assert(
      fc.property(fc.string(), (id) => {
        const bounty = defaultBounty(id);
        expect(bounty).toBeGreaterThanOrEqual(100);
        expect(bounty).toBeLessThanOrEqual(10_000_000);
        expect(String(bounty).replace(/0+$/, '').length).toBeLessThanOrEqual(2);
      }),
    );
  });

  it('reads typed amounts as dollars and keeps other text', () => {
    expect(formatBounty(1_250_000)).toBe('$1,250,000');
    expect(rewardText('5000', '1')).toBe('$5,000');
    expect(rewardText('$2.5m', '1')).toBe('$2,500,000');
    expect(rewardText('1,000', '1')).toBe('$1,000');
    expect(rewardText('3k', '1')).toBe('$3,000');
    expect(rewardText('3 cookies', '1')).toBe('3 cookies');
    expect(rewardText('', '42')).toBe(formatBounty(defaultBounty('42')));
    expect(rewardText('  ', '42')).toBe(formatBounty(defaultBounty('42')));
  });

  it('never throws and never returns nothing', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 60 }), fc.string(), (text, id) => {
        expect(rewardText(text, id).length).toBeGreaterThan(0);
      }),
    );
  });
});

describe('rip years', () => {
  it('runs from the year the account was made to now', () => {
    // 175928847299117063 was made on 2016-04-30 (Discord's documentation example).
    expect(ripYears('175928847299117063', Date.UTC(2026, 11, 14))).toBe('2016 – 2026');
    expect(ripYears('not an id', Date.now())).toBe('');
  });
});

describe('template rendering', () => {
  it('triggered shakes a still in a fast loop, the same every time', async () => {
    const png = await makePng({ width: 120, height: 120 });
    const op: TemplateOp = { kind: 'triggered' };
    const out = await draw(png, op);
    expect(out.width).toBe(triggeredSize(512));
    expect(out.pages).toBe(triggeredCycle.frames);
    expect(out.delay.every((d) => d === triggeredCycle.delay)).toBe(true);
    expect(out.loop).toBe(0);
    expect(out.data.equals((await draw(png, op)).data)).toBe(true);
    // red-tinted and opaque everywhere
    const [r = 0, g = 0, b = 0, a] = pixel(out, 0, 10, 10);
    expect(a).toBe(255);
    expect(r).toBeGreaterThan(g + 40);
    expect(r).toBeGreaterThan(b + 40);
    // the frames differ: it shakes
    const page = out.width * out.pageHeight * 4;
    expect(out.data.subarray(0, page).equals(out.data.subarray(page, 2 * page))).toBe(false);
  });

  it('triggered keeps its shake fast: a long animation plays its start, a short one all of it', async () => {
    const long = await applyTemplate(gradient(40, 40, 100), { kind: 'triggered' }, 512);
    expect(long.pages).toBeLessThanOrEqual(triggeredCycle.maxFrames);
    expect(long.delay.every((d) => d <= triggeredCycle.maxDelay)).toBe(true);
    const short = await applyTemplate(gradient(40, 40, 20), { kind: 'triggered' }, 512);
    expect(short.delay.reduce((a, b) => a + b, 0)).toBe(20 * 50);
    expect(short.delay.every((d) => d <= triggeredCycle.maxDelay)).toBe(true);
  });

  it('wanted is a portrait poster, smaller for an animation, with torn transparent corners', async () => {
    const op: TemplateOp = { kind: 'wanted', name: '', reward: '$100' };
    const still = await applyTemplate(gradient(), op, 512);
    expect(still.width).toBe(512);
    expect(still.pageHeight).toBeGreaterThan(still.width);
    expect(pixel(still, 0, 0, 0)[3]).toBe(0);
    expect(pixel(still, 0, 256, 300)[3]).toBe(255);
    const named = await applyTemplate(gradient(), { ...op, name: 'Name' }, 512);
    expect(named.pageHeight).toBeGreaterThan(still.pageHeight);
    const animated = await applyTemplate(gradient(64, 48, 6), op, 512);
    expect(animated.width).toBe(Math.round(512 * wantedAnimatedScale));
    expect(animated.pages).toBe(6);
  });

  it('wanted backs a transparent photo with paper', async () => {
    const out = await applyTemplate(
      gradient(64, 64, 1, true),
      { kind: 'wanted', name: '', reward: '$1' },
      512,
    );
    // every pixel inside the photo box is opaque
    const x = Math.round(out.width / 2) - 40;
    expect(pixel(out, 0, x, Math.round(out.pageHeight * 0.45))[3]).toBe(255);
  });

  it('jail keeps the size, greys the picture and backs transparency with a wall', async () => {
    const src = gradient(64, 48, 1, true);
    const out = await applyTemplate(src, { kind: 'jail' }, 512);
    expect([out.width, out.pageHeight, out.pages]).toEqual([64, 48, 1]);
    for (let x = 0; x < 64; x += 7) {
      const [r = 0, g = 0, b = 0, a] = pixel(out, 0, x, 30);
      expect(a).toBe(255);
      expect(Math.abs(r - g)).toBeLessThanOrEqual(6);
      expect(Math.abs(b - g)).toBeLessThanOrEqual(8);
    }
  });

  it('rip has the same scene for any source shape and a default epitaph', async () => {
    expect(defaultEpitaph.length).toBeGreaterThan(0);
    const op: TemplateOp = { kind: 'rip', name: '', years: '', epitaph: '' };
    const tall = await applyTemplate(gradient(20, 200), op, 512);
    const wide = await applyTemplate(gradient(200, 20), op, 512);
    expect([tall.width, tall.pageHeight]).toEqual([wide.width, wide.pageHeight]);
    expect(pixel(tall, 0, 0, 0)[3]).toBe(255);
  });

  it('watermarks add a strip for ifunny and shutterstock only', async () => {
    for (const style of watermarkStyles) {
      const out = await applyTemplate(gradient(300, 200), { kind: 'watermark', style }, 512);
      expect(out.width).toBe(300);
      expect(out.pageHeight).toBe(200 + watermarkStripHeight(style, 300));
    }
    expect(watermarkStripHeight('hypercam', 300)).toBe(0);
    expect(watermarkStripHeight('ifunny', 300)).toBeGreaterThan(0);
  });

  it('a stock photo ID is ten digits and stable for the same picture', () => {
    const a = stockImageId(gradient());
    expect(a).toMatch(/^\d{10}$/);
    expect(stockImageId(gradient())).toBe(a);
    expect(stockImageId(gradient(64, 48, 2))).not.toBe(a);
  });

  it('the TV bulge maps the centre to itself and drops nothing inside', () => {
    const { source, light } = tvBarrel(40, 30);
    expect(source[15 * 40 + 20]).toBe(15 * 40 + 20);
    for (const s of source) expect(s).toBeLessThan(40 * 30);
    expect(light[0]).toBeLessThan(light[15 * 40 + 20] ?? 0);
  });

  it('names its files after the template or style', () => {
    expect(templateFileName({ kind: 'triggered' })).toBe('triggered.gif');
    expect(templateFileName({ kind: 'watermark', style: 'ifunny' })).toBe('ifunny.gif');
    expect(templateFileName({ kind: 'frame', style: 'tv', caption: '' })).toBe('tv.gif');
  });
});

describe('templates through renderImage', () => {
  const still = makePng({ width: 120, height: 90 });
  const animated = makeGif({ width: 60, height: 40, frames: 4, delay: 100, loop: 0 });

  it.each(templates)(
    '%s makes a valid GIF from a still and an animation',
    async (_name, template) => {
      const op: ImageOperation = { kind: 'template', template };
      for (const input of [await still, await animated]) {
        const result = await renderImage(input, op);
        expect(result.gif.length).toBeLessThanOrEqual(limits.outputBytes);
        const meta = await sharp(result.gif, { animated: true }).metadata();
        expect(meta.format).toBe('gif');
        expect(meta.width).toBe(result.width);
        expect(meta.pageHeight ?? meta.height).toBeLessThanOrEqual(limits.maxPageHeight);
      }
    },
  );

  it.each(templates)('%s never predicts a rung wider than it draws', async (_name, template) => {
    const input = await makePng({ width: 512, height: 512 });
    const measured = await draw(input, template, 512);
    for (const rung of [384, 256]) {
      const actual = await draw(input, template, rung);
      const predicted = rungOutputWidth(rung, { bytes: 1, width: measured.width }, 512, true);
      expect(predicted, `${rung}`).toBeLessThanOrEqual(actual.width);
    }
  });

  it.each(templates)('%s copes with the tallest and narrowest sources', async (_name, template) => {
    // 40 x 4000 is about the narrowest a tall source can be (`limits.minPageWidth` after the
    // page height cap); every op refuses narrower ones.
    for (const [width, height] of [
      [40, 4000],
      [4000, 16],
      [1, 1],
    ]) {
      const input = await makePng({ width: width ?? 1, height: height ?? 1, alpha: true });
      const out = await draw(input, template);
      expect(out.width).toBeGreaterThan(0);
      expect(out.pageHeight).toBeLessThanOrEqual(limits.maxPageHeight);
      expect(out.width * out.pageHeight * out.pages).toBeLessThanOrEqual(limits.maxStripPixels);
    }
  });
});

describe('template frame budget', () => {
  // 100 frames, a page big enough that the budget keeps few of them at every rung.
  const long = makeGif({ width: 512, height: 512, frames: 100, delay: 40, loop: 0 });
  const framed = templates.filter(([, template]) => template.kind !== 'triggered');

  it.each(framed)(
    '%s decodes exactly the frames it draws, all within the budget',
    async (_name, template) => {
      for (const rung of [512, 384, 256]) {
        const decoded = await decodeFrames(await long, templateDecodeOptions(template, rung));
        const out = await applyTemplate(decoded, template, rung);
        // sampled once, at decode: the template keeps every frame it was given...
        expect(out.pages, `${rung}`).toBe(decoded.pages);
        // ...and every one of them is encoded
        expect(out.pages, `${rung}`).toBeLessThanOrEqual(budgetFrames(out.width * out.pageHeight));
        expect(out.delay.reduce((a, b) => a + b, 0)).toBe(100 * 40);
      }
    },
    60_000,
  );

  it.each(templates)(
    '%s encodes no more pixels on a narrower rung',
    async (_name, template) => {
      const op: ImageOperation = { kind: 'template', template };
      let budget = fullBudget;
      let first = Number.POSITIVE_INFINITY;
      for (const rung of [512, 384, 256]) {
        const out = await renderRung(await long, op, rung, budget);
        const pixels = out.width * out.pageHeight * out.pages;
        expect(pixels, `${rung}`).toBeLessThanOrEqual(first);
        expect(out.pages).toBeLessThanOrEqual(budgetFrames(out.width * out.pageHeight, budget));
        if (budget === fullBudget) {
          budget = { frames: out.pages };
          first = pixels;
        }
      }
    },
    60_000,
  );
});

describe('template decoding', () => {
  it('counts the pages that start within the first milliseconds', () => {
    const delays = Array.from({ length: 10 }, () => 100);
    expect(leadingPages(10, delays, 250)).toBe(3);
    expect(leadingPages(10, delays, undefined)).toBe(10);
    expect(leadingPages(10, delays, 5000)).toBe(10);
    expect(leadingPages(1, undefined, 10)).toBe(1);
    // the first page is always kept, however long it shows
    expect(leadingPages(3, [9000, 100, 100], 2000)).toBe(1);
  });

  it('decodes only the start of an animation and the frames an op can use', async () => {
    const gif = await makeGif({ width: 32, height: 32, frames: 20, delay: 100, loop: 0 });
    const start = await decodeFrames(gif, { maxWidth: 32, firstMs: 500 });
    expect(start.pages).toBe(5);
    const few = await decodeFrames(gif, { maxWidth: 32, maxFrames: () => 4 });
    expect(few.pages).toBe(4);
    expect(few.delay.reduce((a, b) => a + b, 0)).toBe(2000);
    expect(templateDecodeOptions({ kind: 'triggered' }, 512).firstMs).toBe(
      triggeredCycle.maxDelay * triggeredCycle.maxFrames,
    );
  });

  it('decodes a photo at twice its box, never wider than the rung', () => {
    expect(photoDecode(100, 512, () => 1).maxWidth).toBe(200);
    expect(photoDecode(300, 512, () => 1).maxWidth).toBe(512);
    for (const op of [
      { kind: 'rip', name: '', years: '', epitaph: '' },
      { kind: 'wanted', name: '', reward: '$1' },
      ...frameStyles.map((style) => ({ kind: 'frame', style, caption: '' })),
    ] as TemplateOp[]) {
      expect(templateDecodeOptions(op, 512).maxWidth).toBeLessThanOrEqual(512);
    }
  });

  it('a wide source keeps its detail in a cropped photo box', async () => {
    // A 1600 x 400 source cropped to a box of a clamped shape: decoded at the box's width it would
    // have only a few rows to fill a tall box with, so it would be scaled up.
    const decoded = await decodeFrames(
      await makePng({ width: 1600, height: 400 }),
      templateDecodeOptions({ kind: 'rip', name: '', years: '', epitaph: '' }, 512),
    );
    expect(decoded.width).toBeGreaterThan(300);
  });
});

describe('template text layout', () => {
  beforeAll(ensureTemplateFonts);

  it('sizes the painting placard from its title, with the medium line under it', async () => {
    for (const width of [384, 512]) {
      for (const caption of ['', 'The Persistence of Memory', 'x'.repeat(80), 'w '.repeat(40)]) {
        const text = await placardText(width, caption);
        expect(text.width).toBeLessThanOrEqual(Math.round(width * 0.7));
        expect(text.title.width).toBeLessThanOrEqual(text.width);
        expect(text.mediumTop).toBeGreaterThanOrEqual(text.padY + text.title.height);
        expect(text.height).toBeGreaterThanOrEqual(text.mediumTop + text.medium.height);
      }
    }
    // 26 characters at 384 px stay on one legible line
    const title = (await placardText(384, 'The Persistence of Memory')).title;
    expect(title.height).toBeGreaterThanOrEqual(12);
    expect(title.height).toBeLessThan(30);
    // a two-line caption is one title
    const two = await placardText(512, 'one\ntwo');
    const one = await placardText(512, 'one two');
    expect([two.width, two.height]).toEqual([one.width, one.height]);
  });

  it('wraps a long name rather than shrinking it to a strip', async () => {
    const style = { font: (size: number) => `Noto Sans ${size}`, color: '#000000' };
    const name = 'Bartholomew Montgomery Fitzgerald';
    const short = await fitName('Bob', style, { size: 40, width: 300 });
    const long = await fitName(name, style, { size: 40, width: 300 });
    expect(long.width).toBeLessThanOrEqual(300);
    expect(long.height).toBeGreaterThan(short.height * 1.3);
    const word = await fitName('x'.repeat(32), style, { size: 40, width: 100 });
    expect(word.width).toBeLessThanOrEqual(100);
  });

  it('centres the rip text as one block, so missing lines leave no band', () => {
    const area = { top: 100, height: 80 };
    // name, years and epitaph
    expect(stackTops(area, [20, 10, 30], 5)).toEqual([105, 130, 145]);
    // the epitaph alone sits in the middle, not where it would be under a name
    expect(stackTops(area, [30], 5)).toEqual([125]);
    // a block taller than the area starts at its top
    expect(stackTops(area, [60, 40], 5)).toEqual([100, 165]);
    expect(stackTops(area, [], 5)).toEqual([]);
  });

  it('framing an animation yields to the event loop between batches of frames', async () => {
    const frames = gradient(16, 16, 12);
    const spy = vi.spyOn(globalThis, 'setImmediate');
    try {
      await framePhoto(
        frames,
        { width: 32, height: 32 },
        { background: Buffer.alloc(32 * 32 * 4), box: { left: 8, top: 8, width: 16, height: 16 } },
      );
      // every four frames after the first batch: before frames 4 and 8
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('measures a line advance once, and again after a failed measure', async () => {
    let calls = 0;
    let fail = true;
    const render = async (text: string) => {
      calls++;
      if (fail) throw new Error('no text');
      return { data: Buffer.alloc(4), width: 1, height: text.includes('\n') ? 30 : 12 };
    };
    const font = 'Test Advance 12';
    await expect(lineAdvance(font, undefined, render)).rejects.toThrow('no text');
    fail = false;
    await expect(lineAdvance(font, undefined, render)).resolves.toBe(18);
    const after = calls;
    await expect(lineAdvance(font, undefined, render)).resolves.toBe(18);
    expect(calls).toBe(after);
  });

  it('sets Cyrillic and Greek runs of a display line in a heavy face', () => {
    expect(displayMarkup('Bob', '#000')).toBe('<span foreground="#000">Bob</span>');
    const markup = displayMarkup('Дима & Γειά <b>', '#fff');
    expect(markup).toContain('<span font_family="Noto Sans" font_weight="semibold">Дима</span>');
    expect(markup).toContain('<span font_family="Noto Sans" font_weight="semibold">Γειά</span>');
    expect(markup).toContain('&amp;');
    expect(markup).toContain('&lt;b&gt;');
  });
});
