import { seededRandom } from './effect-kit.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  pickPages,
  samplePlan,
} from './frames.js';

// GIF timing effects that reorder frames: boomerang and jumble. Both need an animation (at least 3
// and 4 frames, `minFrames` in the registry). Each works out the pages it shows first and copies
// only those, within the encode budget, so the encode keeps every frame.

/**
 * Which source pages a boomerang shows, with their delays: forwards, then backwards without
 * repeating either end, in at most the frames `budget` allows. A longer source is first sampled
 * down evenly (`samplePlan`, a kept frame taking the delays of those it stands for) to the half of
 * them plus one, turning on its very last frame, so the whole animation still plays both ways at
 * its own speed.
 */
export function boomerangPlan(
  frames: Pick<Frames, 'width' | 'pageHeight' | 'pages' | 'delay'>,
  budget: FrameBudget = fullBudget,
): {
  pages: number[];
  delay: number[];
} {
  // 2n - 2 output frames from n kept ones.
  const keep = boomerangSourceFrames(budgetFrames(frames.width * frames.pageHeight, budget));
  const forwards = samplePlan({ ...frames, loop: 1 }, Math.min(frames.pages, keep));
  const back = forwards.source.slice(1, -1).reverse();
  const backDelay = forwards.delay.slice(1, -1).reverse();
  return { pages: [...forwards.source, ...back], delay: [...forwards.delay, ...backDelay] };
}

/** The most source frames a boomerang of at most `fit` frames shows (at least 2). */
export const boomerangSourceFrames = (fit: number) => Math.max(2, Math.floor(fit / 2) + 1);

/** Plays forwards, then backwards, in a loop. */
export function boomerang(frames: Frames, budget?: FrameBudget): Frames {
  const { pages, delay } = boomerangPlan(frames, budget);
  return pickPages(frames, pages, delay);
}

/** Whether `order` plays as the original when looped: a cyclic shift of 0, 1, 2... */
function loopsAsOriginal(order: readonly number[]): boolean {
  const first = order[0] ?? 0;
  return order.every((page, i) => page === (first + i) % order.length);
}

/**
 * A shuffled order of `count` frames, the same every time, never one that loops as the original
 * (the original order or a shift of it), for 4 or more frames. Fewer can only loop as the original
 * or reversed, so `jumble` refuses them.
 */
export function jumbleOrder(count: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  const random = seededRandom(0x1b3b1e);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j] ?? j, order[i] ?? i];
  }
  // A shuffle can land on a shift of the original: then its first two frames swap places.
  if (count > 1 && loopsAsOriginal(order)) {
    [order[0], order[1]] = [order[1] ?? 1, order[0] ?? 0];
  }
  return order;
}

/**
 * Plays the frames in a random (but fixed) order, each with its own delay: those the budget keeps,
 * sampled evenly first.
 */
export function jumble(frames: Frames, budget: FrameBudget = fullBudget): Frames {
  const kept = samplePlan(frames, budgetFrames(frames.width * frames.pageHeight, budget));
  const order = jumbleOrder(kept.source.length);
  return pickPages(
    frames,
    order.map((i) => kept.source[i] ?? 0),
    order.map((i) => kept.delay[i] ?? 0),
  );
}
