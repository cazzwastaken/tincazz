import type { Frames, WarpField } from '../../src/features/imaging/index.js';

/** A still or animation whose pixels all differ, with some half-transparent ones. */
export function pattern(width: number, height: number, pages = 1, delay = 70): Frames {
  const data = Buffer.alloc(width * height * 4 * pages);
  for (let page = 0; page < pages; page++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = ((page * height + y) * width + x) * 4;
        data[i] = (x * 37 + page * 11) % 256;
        data[i + 1] = (y * 53) % 256;
        data[i + 2] = (x * y + page * 29) % 256;
        data[i + 3] = (x + y) % 7 === 0 ? 128 : 255;
      }
    }
  }
  return {
    data,
    width,
    pageHeight: height,
    pages,
    delay: Array.from({ length: pages }, () => (pages > 1 ? delay : 0)),
    loop: 0,
  };
}

/** The whole map of a field for a `width` x `height` frame. */
export function mapOf(field: WarpField, width: number, height: number): Float32Array {
  const xy = new Float32Array(width * height * 2);
  field(xy, 0, height);
  return xy;
}

/**
 * Counts the turns of the event loop taken while `run` is pending: a callback that re-queues
 * itself with `setImmediate` runs once per turn, and never while synchronous work holds the loop.
 */
export async function turnsDuring(run: () => Promise<unknown>): Promise<number> {
  let turns = 0;
  let running = true;
  const tick = () => {
    turns++;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  try {
    await run();
  } finally {
    running = false;
  }
  return turns;
}
