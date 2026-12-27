import { describe, expect, it } from 'vitest';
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
  type ImageOperation,
  pipeBudgetFrames,
  renderImage,
  renderRung,
  sampleFrames,
} from '../src/features/imaging/index.js';
import { makeGif } from './support/images.js';
import { bubble, caption, opName, pipe } from './support/render.js';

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
