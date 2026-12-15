import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyEffect,
  carveGrid,
  type Frames,
  magikFraction,
  magikGrid,
  magikGridSize,
  makeGrid,
  poseTiming,
  removeSeam,
} from '../src/features/imaging/index.js';
import { pattern, turnsDuring } from './support/warp.js';

/** A grid's brightness: flat, but for a bright column (if given). */
function stripe(width: number, height: number, column = -1): Float32Array {
  const luma = new Float32Array(width * height);
  for (let r = 0; r < height; r++) if (column >= 0) luma[r * width + column] = 255;
  return luma;
}

function buffers(width: number, height: number) {
  return {
    cost: new Float32Array(width * height),
    step: new Int8Array(width * height),
    seam: new Int32Array(Math.max(width, height)),
  };
}

/**
 * A flat grey frame with a busy black and white block in the middle, its checks 8 px wide: larger
 * than a cell of the carving grid, which sees detail only down to its own size.
 */
function busyMiddle(side: number, block: number): Frames {
  const data = Buffer.alloc(side * side * 4, 128);
  const start = (side - block) / 2;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 4;
      data[i + 3] = 255;
      if (x < start || x >= start + block || y < start || y >= start + block) continue;
      const v = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0 ? 0 : 255;
      data.fill(v, i, i + 3);
    }
  }
  return { data, width: side, pageHeight: side, pages: 1, delay: [0], loop: 0 };
}

describe('magik carving', () => {
  it('works on a grid of at most 192 cells a side, in proportion to the frame', () => {
    expect(magikGridSize(512, 512)).toEqual({ width: 192, height: 192 });
    expect(magikGridSize(256, 256)).toEqual({ width: 96, height: 96 });
    expect(magikGridSize(512, 2048)).toEqual({ width: 48, height: 192 });
    expect(magikGridSize(1, 1)).toEqual({ width: magikGrid.minSide, height: magikGrid.minSide });
    expect(magikGridSize(2, 900).width).toBe(magikGrid.minSide);
  });

  it('a vertical seam takes one cell from each row, keeping the rest in order', () => {
    const grid = makeGrid(stripe(12, 8, 5), 12, 8);
    const scratch = buffers(12, 8);
    for (let k = 0; k < 8; k++) removeSeam(grid, true, scratch);
    expect([grid.width, grid.height]).toEqual([4, 8]);
    for (let r = 0; r < 8; r++) {
      const row = [...grid.x.subarray(r * grid.stride, r * grid.stride + grid.width)];
      expect(row).toEqual([...row].sort((a, b) => a - b));
      // The detailed column and its edges outlast the flat ones.
      expect(row).toContain(5.5);
    }
  });

  it('a horizontal seam takes one cell from each column', () => {
    const grid = makeGrid(stripe(6, 10), 6, 10);
    removeSeam(grid, false, buffers(6, 10));
    expect([grid.width, grid.height]).toEqual([6, 9]);
    for (let c = 0; c < 6; c++) {
      const column = Array.from({ length: 9 }, (_, r) => grid.y[r * grid.stride + c] ?? 0);
      expect(column).toEqual([...column].sort((a, b) => a - b));
    }
  });

  it('carves both sides by the same share, in steps, never below two cells', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 1, max: 40 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        async (w, h, fraction) => {
          const luma = Float32Array.from({ length: w * h }, (_, i) => (i * 97) % 256);
          const states = await carveGrid(makeGrid(luma, w, h), fraction, [0.25, 1, 0.5], undefined);
          const sizes = [0.25, 0.5, 1].map((a) => states.get(a));
          let last = { width: w, height: h };
          for (const state of sizes) {
            if (!state) throw new Error('missing state');
            expect(state.width).toBeLessThanOrEqual(last.width);
            expect(state.height).toBeLessThanOrEqual(last.height);
            expect(state.x.length).toBe(state.width * state.height);
            for (let i = 0; i < state.x.length; i++) {
              const x = state.x[i] ?? -1;
              const y = state.y[i] ?? -1;
              expect(x > 0 && x < w && y > 0 && y < h).toBe(true);
            }
            last = state;
          }
          const full = states.get(1);
          expect(full?.width).toBe(Math.max(Math.min(w, 2), w - Math.round(w * fraction)));
          expect(full?.height).toBe(Math.max(Math.min(h, 2), h - Math.round(h * fraction)));
        },
      ),
      { numRuns: 60 },
    );
  });

  it('carves the largest grid a slice at a time, letting the event loop run', async () => {
    const { width, height } = magikGridSize(512, 512);
    const luma = Float32Array.from({ length: width * height }, (_, i) => (i * 7919) % 256);
    const turns = await turnsDuring(() =>
      carveGrid(makeGrid(luma, width, height), magikFraction(10), [1], undefined),
    );
    expect(turns).toBeGreaterThan(20);

    const controller = new AbortController();
    controller.abort();
    await expect(
      carveGrid(makeGrid(luma, width, height), 0.5, [1], controller.signal),
    ).rejects.toThrow();
  });

  it('strength picks how much is carved: about half at the default', () => {
    expect(magikFraction(5)).toBeCloseTo(0.5, 1);
    expect(magikFraction(1)).toBeLessThan(magikFraction(5));
    expect(magikFraction(10)).toBe(0.75);
  });
});

describe('magik', () => {
  it('keeps the detail and melts the plain parts away: the busy middle grows', async () => {
    const src = busyMiddle(96, 32);
    const out = await applyEffect(src, 'magik');
    const bytes = 96 * 96 * 4;
    const busyShare = (data: Buffer) => {
      let busy = 0;
      for (let i = 0; i < bytes; i += 4) if (Math.abs((data[i] ?? 128) - 128) > 64) busy++;
      return busy / (bytes / 4);
    };
    const hold = out.data.subarray(poseTiming.ease * bytes, (poseTiming.ease + 1) * bytes);
    expect(busyShare(hold)).toBeGreaterThan(2 * busyShare(src.data));
  });

  it('eases a still in and out; an animation keeps its frames, with one carve for all', async () => {
    const still = await applyEffect(pattern(48, 40), 'magik');
    expect([still.width, still.pageHeight, still.pages]).toEqual([48, 40, 2 * poseTiming.ease]);
    // Three copies of one frame stay identical: the seams do not flicker between frames.
    const one = pattern(48, 40);
    const animation: Frames = {
      ...one,
      data: Buffer.concat([one.data, one.data, one.data]),
      pages: 3,
      delay: [60, 60, 60],
      loop: 3,
    };
    const out = await applyEffect(animation, 'magik');
    expect([out.pages, out.delay, out.loop]).toEqual([3, [60, 60, 60], 3]);
    const bytes = 48 * 40 * 4;
    expect(out.data.subarray(0, bytes).equals(out.data.subarray(2 * bytes))).toBe(true);
    expect(out.data.subarray(0, bytes).equals(one.data)).toBe(false);
  });

  it('is the same every time, and copes with tiny and thin frames', async () => {
    const a = await applyEffect(pattern(30, 20), 'magik');
    const b = await applyEffect(pattern(30, 20), 'magik');
    expect(a.data.equals(b.data)).toBe(true);
    for (const [w, h] of [
      [1, 1],
      [2, 40],
      [40, 1],
    ] as const) {
      const out = await applyEffect(pattern(w, h), 'magik', {
        value: { kind: 'integer', amount: 10 },
      });
      expect([out.width, out.pageHeight], `${w}x${h}`).toEqual([w, h]);
    }
  });

  it('bounds the work of a full-strength carve: one seam search over the grid per seam', () => {
    // The largest grid carved at 10 by hand, counting the cells every seam search visits: the
    // carve is the only work that grows faster than the pixels, so this bounds magik's cost
    // whatever the machine (about 30-65 ms of JavaScript, in slices).
    const { width, height } = magikGridSize(4096, 4096);
    const luma = Float32Array.from({ length: width * height }, (_, i) => (i * 7919) % 256);
    const grid = makeGrid(luma, width, height);
    const fraction = magikFraction(10);
    const seams = Math.round(width * fraction) + Math.round(height * fraction);
    let visited = 0;
    for (let seam = 0; seam < seams; seam++) {
      visited += removeSeam(grid, seam % 2 === 0, buffers(width, height));
    }
    expect(seams).toBeLessThanOrEqual(2 * 0.75 * magikGrid.side);
    expect(visited).toBeLessThanOrEqual(seams * magikGrid.side * magikGrid.side);
    // Seams shrink the grid, so the later ones visit fewer cells.
    expect(visited).toBeLessThan(0.8 * seams * width * height);
  });
});
