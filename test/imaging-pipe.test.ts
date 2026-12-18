import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  applyEffect,
  applyPipe,
  budgetFrames,
  buildRung,
  type EffectName,
  effectFrameWise,
  effectNames,
  effectNeedsAnimation,
  effectSampling,
  effectUpscales,
  type Frames,
  frameWise,
  fullBudget,
  type ImageOperation,
  ImagingError,
  messages,
  type PipeStep,
  parsePipeChain,
  pipeBudgetFrames,
  pipeFrameWise,
  pipePageWeight,
  pipeSampling,
  pipeStepError,
  pipeUpscales,
  renderImage,
  renderRung,
  sampleFrames,
} from '../src/features/imaging/index.js';
import { makeGif, makePng } from './support/images.js';

/** The steps of a pipe written as a player would. */
function steps(text: string): PipeStep[] {
  const parsed = parsePipeChain(text);
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.steps;
}

const pipe = (text: string): ImageOperation => ({ kind: 'pipe', steps: steps(text) });

/** A strip whose pixels all differ, so any change shows. */
function strip(width: number, pageHeight: number, pages: number, loop = 0): Frames {
  const data = Buffer.alloc(width * pageHeight * 4 * pages);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + (i >> 9) * 11) % 256;
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return {
    data,
    width,
    pageHeight,
    pages,
    delay: Array.from({ length: pages }, (_, i) => 40 + 10 * (i % 3)),
    loop,
  };
}

const same = (a: Frames, b: Frames) => {
  expect([a.width, a.pageHeight, a.pages, a.loop]).toEqual([
    b.width,
    b.pageHeight,
    b.pages,
    b.loop,
  ]);
  expect(a.delay).toEqual(b.delay);
  expect(a.data.equals(b.data)).toBe(true);
};

describe('pipe metadata', () => {
  it('is frame-wise only when every step is, and upscales when any step does', () => {
    for (const a of effectNames) {
      for (const b of ['deepfry', 'spin', 'speed'] as const) {
        const both = [{ effect: a }, { effect: b }];
        expect(pipeFrameWise(both)).toBe(effectFrameWise(a) && effectFrameWise(b));
        expect(frameWise({ kind: 'pipe', steps: both })).toBe(pipeFrameWise(both));
        expect(pipeUpscales(both)).toBe(effectUpscales(a) || effectUpscales(b));
      }
    }
  });

  it('samples for its first step that is not frame-wise, and as stopping when any step stops', () => {
    for (const effect of effectNames) {
      expect(pipeSampling([{ effect }])).toEqual(effectSampling(effect));
    }
    // deepfry keeps every frame, so boomerang decides how many source frames it takes.
    expect(pipeSampling(steps('deepfry > boomerang'))).toEqual(effectSampling('boomerang'));
    // spin samples what it is given: a later boomerang takes from what spin made.
    expect(pipeSampling(steps('spin > boomerang'))).toEqual({ stops: true });
    expect(pipeSampling(steps('speed > freeze > invert'))).toEqual({ stops: true });
    expect(pipeSampling(steps('deepfry > invert'))).toEqual({});
  });
});

describe('one step', () => {
  // Every effect as a pipe of one decodes and draws exactly what the effect does.
  let gif: Promise<Buffer> | undefined;
  let png: Promise<Buffer> | undefined;
  const smallGif = () => {
    gif ??= makeGif({ width: 64, height: 48, frames: 5, delay: [40, 60, 40, 80, 40], loop: 0 });
    return gif;
  };
  const smallPng = () => {
    png ??= makePng({ width: 90, height: 60 });
    return png;
  };

  it.each(effectNames.filter((name) => name !== 'uncaption'))(
    '%s gives the same frames as the effect',
    async (effect) => {
      const sources = effectNeedsAnimation(effect)
        ? [await smallGif()]
        : [await smallGif(), await smallPng()];
      for (const input of sources) {
        for (const maxWidth of [512, 256]) {
          const alone = await renderRung(input, { kind: 'effect', effect }, maxWidth);
          const piped = await renderRung(input, { kind: 'pipe', steps: [{ effect }] }, maxWidth);
          same(piped, sampleFrames(alone, budgetFrames(alone.width * alone.pageHeight)));
        }
      }
    },
    30_000,
  );

  // 60 pages of 512 x 512: past the encode budget (30 of them), so the decode samples.
  let long: Promise<Buffer> | undefined;
  const longGif = () => {
    long ??= makeGif({ width: 512, height: 512, frames: 60, delay: 40, loop: 0 });
    return long;
  };

  it.each([
    'boomerang',
    'freeze',
    'reverse',
    'jumble',
    'speed',
    'deepfry',
    'circle',
    'squish',
    'spin',
    'magik',
    'rotate',
    'boom',
  ] as const)(
    '%s decodes the frames the effect decodes from a long GIF',
    async (effect) => {
      const input = await longGif();
      const alone = await renderRung(input, { kind: 'effect', effect }, 512, fullBudget);
      const piped = await renderRung(input, { kind: 'pipe', steps: [{ effect }] }, 512);
      same(piped, alone);
    },
    60_000,
  );

  it('decodes no more frames than any step of a frame-wise pipe can encode', async () => {
    const input = await longGif();
    // squish halves the page, so its output could keep 60; deepfry's full pages keep 30.
    const squished = await renderRung(input, pipe('squish'), 512);
    expect(squished).toMatchObject({ width: 256, pageHeight: 512, pages: 60 });
    const both = await renderRung(input, pipe('deepfry > squish'), 512);
    expect(both).toMatchObject({ width: 256, pageHeight: 512 });
    expect(both.pages).toBe(budgetFrames(512 * 512));
  }, 60_000);

  it('decodes for the first step that is not frame-wise what fits the pages it is given', async () => {
    const input = await longGif();
    // spin alone keeps what fits 512 x 512; after squish, what fits 256 x 512 (all 60).
    expect((await renderRung(input, pipe('spin'), 512)).pages).toBe(budgetFrames(512 * 512));
    expect((await renderRung(input, pipe('squish > spin'), 512)).pages).toBe(60);
    // boomerang takes about half of what fits, and plays them both ways.
    const boomerang = await renderRung(input, pipe('squish > boomerang'), 512);
    expect(boomerang.pages).toBeLessThanOrEqual(budgetFrames(256 * 512));
  }, 60_000);

  it('decodes for a step that turns its pages bigger what fits the pages it makes', async () => {
    // 60 frames of 512 x 128 fit whole; turned 45 degrees they make pages of about 452 x 452.
    const input = await makeGif({ width: 512, height: 128, frames: 60, delay: 40, loop: 0 });
    const decodes = async (text: string) => {
      const { frames, decoded } = await buildRung(input, pipe(text), 512);
      expect(frames.pages, text).toBe(decoded);
      return { decoded, fit: Math.min(60, budgetFrames(frames.width * frames.pageHeight)) };
    };
    const turned = await decodes('rotate 45');
    expect(turned.fit).toBeLessThan(60);
    expect(turned.decoded).toBe(turned.fit);
    // After deepfry (same pages) it decodes the same; after squish, what fits its turned pages.
    expect((await decodes('deepfry > rotate 45')).decoded).toBe(turned.fit);
    const squished = await decodes('squish > rotate 45');
    expect(squished.decoded).toBe(squished.fit);
    expect(squished.decoded).toBeGreaterThan(turned.fit);
  }, 60_000);

  it('keeps the frames of its first rung down the ladder', async () => {
    // 60 frames of 512 x 1400: deepfry keeps 9 (three steps weigh its pages), which spin plays
    // twice over squish's narrower pages. A narrower rung decodes the same 9, not the 16 that
    // would fit it, which spin would play once: 16 frames, not the 18 the first rung encoded.
    const input = await makeGif({ width: 512, height: 1400, frames: 60, delay: 40, loop: 0 });
    const op = pipe('deepfry > squish > spin');
    const first = await renderImage(input, op);
    expect(first).toMatchObject({ step: 0, pages: 18 });
    const smaller = await renderImage(input, op, { maxBytes: first.gif.length - 1 });
    expect(smaller).toMatchObject({ step: 2, width: 192, pages: first.pages });
  }, 60_000);
});

describe('steps in turn', () => {
  it('applies each effect to what the one before made', async () => {
    const frames = strip(40, 30, 3);
    const chain = steps('hflip > tint blue > tile 2 > swirl 5');
    let expected = frames;
    for (const step of chain) {
      expected = await applyEffect(expected, step.effect, { value: step.value, maxWidth: 512 });
    }
    same(await applyPipe(frames, chain, { maxWidth: 512, budget: fullBudget }), expected);
  });

  it('lets a still set moving reach the steps after it', async () => {
    const input = await makePng({ width: 120, height: 90 });
    const spun = await renderRung(input, pipe('spin'), 512);
    const faster = await renderRung(input, pipe('spin > speed'), 512);
    expect(spun.pages).toBe(20);
    expect(faster.pages).toBe(20);
    expect(faster.delay).toEqual(spun.delay.map((d) => d / 2));
    // A step that needs a GIF before anything moves names itself.
    const error = await renderImage(input, pipe('invert > speed > spin')).catch((e) => e);
    expect(error).toBeInstanceOf(ImagingError);
    expect(error.message).toBe(pipeStepError(1, { effect: 'speed' }, messages.notAnimated));
    expect(error.message).toMatch(/^Step 2 \(`speed`\): That effect needs an animated GIF\. /);
  }, 30_000);

  it("names the step of an effect's own error", async () => {
    const error = await applyPipe(strip(40, 30, 1), steps('jpeg > uncaption'), {
      maxWidth: 512,
      budget: fullBudget,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ImagingError);
    expect(error.message).toBe(`Step 2 (\`uncaption\`): ${messages.noCaptionBar}`);
  });

  it('passes an abort on as it was thrown, between steps too', async () => {
    const controller = new AbortController();
    const reason = new Error('job timed out');
    let seen = 0;
    const run = applyPipe(
      strip(40, 30, 2),
      steps('invert > hflip > vflip'),
      { signal: controller.signal, maxWidth: 512, budget: fullBudget },
      () => {
        seen++;
        if (seen === 1) controller.abort(reason);
      },
    );
    await expect(run).rejects.toBe(reason);
    expect(seen).toBe(1);
  });

  it('keeps every step to the frame budget of its own pages', async () => {
    // hflip keeps every frame it is given: the pipe samples them down after it, as the encode would.
    const frames = strip(40, 30, 10, 1);
    const budget = { frames: 4 };
    const seen: number[] = [];
    const out = await applyPipe(frames, steps('hflip > invert'), { maxWidth: 512, budget }, (f) =>
      seen.push(f.pages),
    );
    expect(seen).toEqual([4, 4]);
    const flipped = await applyEffect(frames, 'hflip');
    same(out, await applyEffect(sampleFrames(flipped, 4), 'invert'));
    // An animation that stops still ends on its last frame.
    expect(out.loop).toBe(1);
  });

  it('turns a still into motion and moves it again, within the budget at every step', async () => {
    // 512 x 2048: 7 frames fit, so spin makes 7 and every step after keeps to them.
    const input = await makePng({ width: 512, height: 2048 });
    const seen: number[] = [];
    const op = pipe('spin > rainbow > wave > boomerang');
    const frames = await renderRung(input, op, 512);
    expect(frames.pages).toBeLessThanOrEqual(budgetFrames(512 * 2048));
    const decoded = await renderRung(input, { kind: 'gif' }, 512);
    await applyPipe(
      decoded,
      op.kind === 'pipe' ? op.steps : [],
      { maxWidth: 512, budget: fullBudget },
      (f) => seen.push(f.pages * f.width * f.pageHeight),
    );
    for (const pixels of seen) expect(pixels).toBeLessThanOrEqual(8_000_000);
  }, 60_000);
});

describe('a long pipe', () => {
  it('keeps the whole frame budget up to two steps, and fewer frames past them', () => {
    for (const [count, weight] of [
      [1, 1],
      [2, 1],
      [3, 1.18],
      [4, 1.36],
      [5, 1.54],
    ]) {
      expect(pipePageWeight(count ?? 0)).toBeCloseTo(weight ?? 0, 10);
    }
    const page = 512 * 512;
    const frames = (text: string) => pipeBudgetFrames(page, steps(text), fullBudget);
    expect(frames('invert')).toBe(budgetFrames(page));
    expect(frames('invert > invert')).toBe(30);
    expect(frames('invert > invert > invert')).toBe(25);
    expect(frames('invert > invert > invert > invert')).toBe(22);
    expect(frames('invert > invert > invert > invert > invert')).toBe(19);
    // Never more than the budget's frames, and always one.
    expect(pipeBudgetFrames(page, steps('jpeg > jpeg > jpeg > jpeg > jpeg'), { frames: 9 })).toBe(
      9,
    );
    expect(
      pipeBudgetFrames(512 * 100_000, steps('jpeg > jpeg > jpeg > jpeg > jpeg'), fullBudget),
    ).toBe(1);
  });

  it('decodes and makes only the frames its steps may keep', async () => {
    const input = await makeGif({ width: 512, height: 512, frames: 60, delay: 40, loop: 0 });
    // Frame-wise or not, five steps decode 19 frames of 512 x 512 where one effect decodes 30.
    expect((await renderRung(input, pipe('deepfry > jpeg > jpeg > jpeg > jpeg'), 512)).pages).toBe(
      19,
    );
    expect((await renderRung(input, pipe('deepfry > jpeg > jpeg > jpeg'), 512)).pages).toBe(22);
    expect((await renderRung(input, pipe('deepfry > jpeg > jpeg'), 512)).pages).toBe(25);
    expect((await renderRung(input, pipe('swirl > wave > jpeg > jpeg > jpeg'), 512)).pages).toBe(
      19,
    );
    // A still set moving late in a long pipe makes no more than the pipe keeps: rainbow makes 24.
    const still = await makePng({ width: 512, height: 512 });
    const seen: number[] = [];
    const decoded = await renderRung(still, { kind: 'gif' }, 512);
    const rainbow = steps('invert > hflip > vflip > invert > rainbow');
    const out = await applyPipe(decoded, rainbow, { maxWidth: 512, budget: fullBudget }, (f) =>
      seen.push(f.pages),
    );
    expect(seen).toEqual([1, 1, 1, 1, 19]);
    expect(out.pages).toBe(19);
    expect((await applyEffect(decoded, 'rainbow')).pages).toBe(24);
  }, 60_000);
});

describe('renderImage', () => {
  it('renders a pipe as one GIF named for the pipe', async () => {
    const input = await makeGif({ width: 80, height: 60, frames: 4, delay: 50, loop: 0 });
    const result = await renderImage(input, pipe('deepfry > swirl 5 > speed'));
    const meta = await sharp(result.gif, { animated: true }).metadata();
    expect(meta.pages).toBe(4);
    // speed halved every delay: 4 frames of 50 ms play in 4 x 30 ms (whole centiseconds).
    expect((meta.delay ?? []).reduce((a, b) => a + b, 0)).toBe(120);
  });

  it.each<[string, EffectName[]]>([
    ['deepfry > swirl', ['deepfry', 'swirl']],
    ['spin > rainbow', ['spin', 'rainbow']],
    ['magik > jpeg > speed', ['magik', 'jpeg', 'speed']],
  ])(
    'runs %s on a still and on a GIF',
    async (text, names) => {
      expect(steps(text).map((step) => step.effect)).toEqual(names);
      for (const input of [
        await makePng({ width: 120, height: 90 }),
        await makeGif({ width: 120, height: 90, frames: 3, delay: 60, loop: 0 }),
      ]) {
        const result = await renderImage(input, pipe(text));
        expect(result.pages).toBeGreaterThan(1);
      }
    },
    60_000,
  );
});
