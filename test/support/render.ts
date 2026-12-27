import { expect } from 'vitest';
import {
  budgetFrames,
  buildRung,
  fullBudget,
  type ImageOperation,
  parsePipeChain,
} from '../../src/features/imaging/index.js';
import { makeGif, makePng } from './images.js';

export const bubble: ImageOperation = { kind: 'bubble', style: 'white', tail: 'left' };
export const caption: ImageOperation = { kind: 'caption', text: 'hello there' };

/** A pipe of effects written as a player would (`deepfry > swirl 5`). */
export function pipe(text: string): ImageOperation {
  const parsed = parsePipeChain(text);
  if ('error' in parsed) throw new Error(parsed.error);
  return { kind: 'pipe', steps: parsed.steps };
}

/** An op's name in a test title: the effect, the pipe as written, or the kind. */
export function opName(op: ImageOperation): string {
  if (op.kind === 'effect') return op.effect;
  if (op.kind === 'pipe') return op.steps.map((step) => step.effect).join(' > ');
  return op.kind;
}

/**
 * Pixels and pages each rung encodes, the later rungs kept to the first rung's frames (and a
 * pipe to the source frames it decoded), as `renderImage` keeps them.
 */
export async function rungs(input: Buffer, op: ImageOperation) {
  const out: { width: number; pages: number; pixels: number }[] = [];
  let budget = fullBudget;
  let sources: number | undefined;
  for (const maxWidth of [512, 384, 256]) {
    const { frames, decoded } = await buildRung(input, op, maxWidth, budget, undefined, sources);
    // The op kept to the budget itself: the encode's backstop never samples it again.
    expect(frames.pages, `${maxWidth}`).toBeLessThanOrEqual(
      budgetFrames(frames.width * frames.pageHeight, budget),
    );
    sources ??= decoded;
    if (budget === fullBudget || frames.pages < budget.frames) budget = { frames: frames.pages };
    out.push({
      width: frames.width,
      pages: frames.pages,
      pixels: frames.pages * frames.width * frames.pageHeight,
    });
  }
  return out;
}

let still: Promise<Buffer> | undefined;
let gif: Promise<Buffer> | undefined;

/** A 512 x 1400 still, made once per test file. */
export function tallStill(): Promise<Buffer> {
  still ??= makePng({ width: 512, height: 1400 });
  return still;
}

/** A 60-page GIF of 512 x 1600, made once per test file. */
export function tallGif(): Promise<Buffer> {
  gif ??= makeGif({ width: 512, height: 1600, frames: 60, delay: 40, loop: 0 });
  return gif;
}

/** Fails when a narrower rung encodes more frames or pixels than the one before it. */
export const expectNeverRises = (steps: { pages: number; pixels: number }[], name: string) => {
  for (let i = 1; i < steps.length; i++) {
    expect(steps[i]?.pages, name).toBeLessThanOrEqual(steps[i - 1]?.pages ?? 0);
    expect(steps[i]?.pixels, name).toBeLessThanOrEqual(steps[i - 1]?.pixels ?? 0);
  }
};
