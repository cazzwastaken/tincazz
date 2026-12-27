import { describe, expect, it } from 'vitest';
import { makePng } from './support/images.js';
import { expectNeverRises, rungs, tallGif, tallStill } from './support/render.js';

describe('size ladder', () => {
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
        await rungs(await tallStill(), { kind: 'effect', effect }),
        `${effect} still`,
      );
      expectNeverRises(await rungs(await tallGif(), { kind: 'effect', effect }), `${effect} gif`);
    },
    60_000,
  );
});
