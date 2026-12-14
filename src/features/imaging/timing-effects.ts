import { limits } from './config.js';
import { frameBytes, seededRandom } from './effect-kit.js';
import { type Frames, sampleGroups } from './frames.js';

// GIF timing effects that reorder frames: boomerang and jumble. Both need an animation (at least 3
// and 4 frames, `minFrames` in the registry).

/** Builds frames from the source pages and delays listed, in that order. */
function pick(frames: Frames, pages: readonly number[], delay: readonly number[]): Frames {
  const bytes = frameBytes(frames);
  const data = Buffer.alloc(bytes * pages.length);
  pages.forEach((from, page) => {
    frames.data.copy(data, page * bytes, from * bytes, (from + 1) * bytes);
  });
  return { ...frames, data, pages: pages.length, delay: [...delay] };
}

/**
 * Which source pages a boomerang shows, with their delays: forwards, then backwards without
 * repeating either end. When twice the frames would pass the frame or pixel limit, the source is
 * first sampled down evenly (a kept frame takes the delays of those it stands for), so the whole
 * animation still plays both ways at its own speed.
 */
export function boomerangPlan(frames: Pick<Frames, 'width' | 'pageHeight' | 'pages' | 'delay'>): {
  pages: number[];
  delay: number[];
} {
  const cap = Math.min(
    limits.maxFrames,
    Math.floor(limits.maxStripPixels / (frames.width * frames.pageHeight)),
  );
  // 2n - 2 output frames from n kept ones.
  const keep = Math.max(2, Math.min(frames.pages, Math.floor(cap / 2) + 1));
  const groups = sampleGroups(frames.pages, keep);
  const kept = groups.map((group) => group[0] ?? 0);
  const keptDelay = groups.map((group) =>
    group.reduce((sum, p) => sum + (frames.delay[p] ?? 0), 0),
  );
  const back = kept.slice(1, -1).reverse();
  const backDelay = keptDelay.slice(1, -1).reverse();
  return { pages: [...kept, ...back], delay: [...keptDelay, ...backDelay] };
}

/** Plays forwards, then backwards, in a loop. */
export function boomerang(frames: Frames): Frames {
  const { pages, delay } = boomerangPlan(frames);
  return pick(frames, pages, delay);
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

/** Plays the frames in a random (but fixed) order, each with its own delay. */
export function jumble(frames: Frames): Frames {
  const order = jumbleOrder(frames.pages);
  return pick(
    frames,
    order,
    order.map((page) => frames.delay[page] ?? 0),
  );
}
