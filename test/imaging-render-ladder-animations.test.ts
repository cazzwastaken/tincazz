import { describe, it } from 'vitest';
import type { ImageOperation } from '../src/features/imaging/index.js';
import { caption, expectNeverRises, pipe, rungs, tallGif } from './support/render.js';

describe('size ladder', () => {
  it.each<[string, ImageOperation]>([
    ['gif', { kind: 'gif' }],
    ['caption', caption],
    ['motivate', { kind: 'motivate', top: 'TITLE', bottom: 'under it' }],
    ['deepfry', { kind: 'effect', effect: 'deepfry' }],
    ['reverse', { kind: 'effect', effect: 'reverse' }],
    ['jumble', { kind: 'effect', effect: 'jumble' }],
    ['boomerang', { kind: 'effect', effect: 'boomerang' }],
    ['boom', { kind: 'effect', effect: 'boom' }],
    ['the pipe boomerang > deepfry', pipe('boomerang > deepfry')],
    ['the pipe reverse > spin > jumble', pipe('reverse > spin > jumble')],
    ['the pipe speed > speed > freeze', pipe('speed > speed > freeze')],
  ])(
    '%s keeps a tall animation to the first rung frames',
    async (name, op) => {
      // More than 50 pages of 512 x 1600: a narrower rung's strip could hold more of them.
      expectNeverRises(await rungs(await tallGif(), op), name);
    },
    60_000,
  );
});
