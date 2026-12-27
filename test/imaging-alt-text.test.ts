import { expect, it } from 'vitest';
import { imageAlt } from '../src/features/imaging/alt-text.js';
import { effectNames } from '../src/features/imaging/effect-registry.js';
import { maxPipeSteps } from '../src/features/imaging/pipe.js';
import type { ImageOperation } from '../src/features/imaging/render.js';

const typed = 'something typed';

it.each<ImageOperation>([
  { kind: 'caption', text: typed },
  { kind: 'greentext', text: typed },
  { kind: 'motivate', top: typed, bottom: typed },
  { kind: 'meme', top: typed, bottom: typed },
  { kind: 'template', template: { kind: 'wanted', name: typed, reward: typed } },
  { kind: 'template', template: { kind: 'rip', name: typed, years: typed, epitaph: typed } },
  { kind: 'template', template: { kind: 'frame', style: 'polaroid', caption: typed } },
])('describes a $kind without the text people gave', (op) => {
  expect(imageAlt(op)).not.toBe('');
  expect(imageAlt(op)).not.toContain(typed);
});

it("keeps the longest pipe within Discord's 1024 characters", () => {
  const longest = effectNames.reduce((a, b) =>
    imageAlt({ kind: 'effect', effect: b }).length > imageAlt({ kind: 'effect', effect: a }).length
      ? b
      : a,
  );
  const steps = Array.from({ length: maxPipeSteps }, () => ({ effect: longest }));
  expect(imageAlt({ kind: 'pipe', steps }).length).toBeLessThanOrEqual(1024);
});
