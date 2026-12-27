import { describe, expect, it } from 'vitest';
import { makePng } from './support/images.js';
import { expectNeverRises, pipe, rungs, tallGif, tallStill } from './support/render.js';

describe('size ladder', () => {
  it.each([
    'spin > rainbow',
    'squish > spin',
    'deepfry > squish > spin',
    'squish > spin > invert > hflip > rainbow',
    'spin > rotate 45',
    'deepfry > swirl',
    'magik > jpeg > speed',
    'zoom > glitch > tint blue',
    'bulge 8 > spin > boomerang',
  ])(
    'the pipe %s encodes no more pixels on a narrower rung',
    async (text) => {
      expectNeverRises(await rungs(await tallStill(), pipe(text)), `${text} still`);
      expectNeverRises(await rungs(await tallGif(), pipe(text)), `${text} gif`);
    },
    60_000,
  );

  // A step that makes frames for a tall page, then one that makes the page small (`circle`), then
  // one that makes frames again: a narrower rung fits more of the first step's frames (a 256 x
  // 1024 page four times as many as a 512 x 2048 one), which the last step plays on. Kept to the
  // frames of the rung before (18, then 11), not only the first's (18, which let 256 px make 16),
  // they never rise.
  let still2048: Promise<Buffer> | undefined;
  it.each([
    'bounce > circle > bounce',
    'bounce > circle > wave',
    'bounce > hflip > circle > wave 1 > bounce',
  ])(
    'the pipe %s on a tall still moves in no more frames on a narrower rung',
    async (text) => {
      still2048 ??= makePng({ width: 512, height: 2048 });
      const steps = await rungs(await still2048, pipe(text));
      expectNeverRises(steps, text);
      expect(steps[0]?.pages).toBeGreaterThan(steps[1]?.pages ?? 0);
    },
    60_000,
  );
});
