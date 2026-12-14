import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  applyEffect,
  applyMeme,
  applyMotivate,
  type EffectName,
  type Frames,
  mapBytes,
  renderPages,
} from '../src/features/imaging/index.js';
import { yieldToLoop } from '../src/features/imaging/raster.js';

// Counts the turns the modules take through the shared helper; it still yields as before.
vi.mock('../src/features/imaging/raster.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/features/imaging/raster.js')>();
  return { ...actual, yieldToLoop: vi.fn(actual.yieldToLoop) };
});

// Image work runs on the bot's event loop: per-pixel JavaScript must give timers and I/O a turn
// between pages, without changing a single output byte.

/** A deterministic strip whose pixels all differ, alpha included. */
function strip(width: number, height: number, pages: number): Frames {
  const data = Buffer.alloc(width * height * 4 * pages);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + (i >> 7) * 11) % 256;
  return {
    data,
    width,
    pageHeight: height,
    pages,
    delay: Array.from({ length: pages }, () => 50),
    loop: 0,
  };
}

/** Counts turns of the event loop (one `setImmediate` per turn) until `stop` is called. */
function countTurns() {
  let turns = 0;
  let running = true;
  const turn = () => {
    turns++;
    if (running) setImmediate(turn);
  };
  setImmediate(turn);
  return {
    stop: () => {
      running = false;
      return turns;
    },
  };
}

const busy = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // hold the event loop, like per-pixel JavaScript
  }
};

describe('renderPages', () => {
  it('gives the event loop a turn before each page, even when pages do no sharp work', async () => {
    const order: string[] = [];
    const data = await renderPages({ width: 1, pageHeight: 1 }, 6, undefined, async (index) => {
      order.push(`page ${index}`);
      setImmediate(() => order.push(`turn after ${index}`));
      return Buffer.from([index, 0, 0, 255]);
    });
    expect(order).toEqual(
      [0, 1, 2, 3, 4, 5].flatMap((i) => (i < 5 ? [`page ${i}`, `turn after ${i}`] : [`page ${i}`])),
    );
    expect([...data].filter((_, i) => i % 4 === 0)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('lets a due timer fire while long pages render', async () => {
    let fired = false;
    setTimeout(() => {
      fired = true;
    }, 1);
    let firedBeforeLastPage = false;
    await renderPages({ width: 1, pageHeight: 1 }, 20, undefined, async (index) => {
      busy(2);
      if (index === 19) firedBeforeLastPage = fired;
      return Buffer.alloc(4);
    });
    expect(firedBeforeLastPage).toBe(true);
  });

  it('rejects with the first failing page, even one that fails while the next waits', async () => {
    const failure = new Error('page 0 failed');
    await expect(
      renderPages({ width: 1, pageHeight: 1 }, 8, undefined, (index) =>
        index === 0 ? Promise.reject(failure) : Promise.resolve(Buffer.alloc(4)),
      ),
    ).rejects.toBe(failure);
  });
});

describe('mapBytes', () => {
  it('gives the event loop a turn per page', async () => {
    const frames = strip(8, 8, 6);
    const turns = countTurns();
    await mapBytes(frames, (src, dst, i) => {
      dst[i] = src[i] ?? 0;
    });
    expect(turns.stop()).toBeGreaterThanOrEqual(frames.pages);
  });

  it('maps every pixel of every page as a whole-strip loop would', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 9 }),
        fc.integer({ min: 1, max: 9 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 0, max: 255 }),
        async (width, height, pages, salt) => {
          const frames = strip(width, height, pages);
          const map = (src: Buffer, dst: Buffer, i: number) => {
            dst[i] = ((src[i] ?? 0) + salt + i) % 256;
            dst[i + 1] = (src[i + 2] ?? 0) ^ salt;
            dst[i + 2] = (i >> 2) % 256;
          };
          const expected = Buffer.alloc(frames.data.length);
          for (let i = 0; i < expected.length; i += 4) {
            map(frames.data, expected, i);
            expected[i + 3] = frames.data[i + 3] ?? 0;
          }
          const out = await mapBytes(frames, map);
          expect(out.data.equals(expected)).toBe(true);
          expect(out.delay).toEqual(frames.delay);
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe('per-pixel effects', () => {
  // Effects done in JavaScript, page by page. The hashes are the output of the whole-strip
  // implementations they replaced, so splitting the work into pages changed no byte.
  const golden: Record<string, string> = {
    invert: '2e3bc234491040e3a16cb8b8c95372916f58da187a8b5c36ccc77eb52712416c',
    greyscale: '4a741cb8a99734d788606163ae73c79584b9f5c9f83ce99878cce02c8ea14e74',
    tint: '4e5add98d3c4cb80d283de2ab26951b8a9a896766437ea945a5132cd1099218f',
    circle: 'd0392f360758ad7493a85aa40f5461893a8dc6847b0f23ebb6c08a860769edd3',
    haah: '614c43b2ba25d404393d0fd20de12f877bde47c7a18ae98f07d92e71da40cc54',
    waaw: 'de532ef20959037e5367732d782a35691edb2c1dae3cfb988e211c61553ef0e8',
    shake: '70ee3042a29fe22c5e275963c33af8ce60ed04b992f0d3235106a79eedc50a30',
  };

  for (const [effect, hash] of Object.entries(golden)) {
    it(`${effect} gives the event loop a turn per page and keeps its output`, async () => {
      const frames = strip(24, 16, 6);
      const turns = countTurns();
      const out = await applyEffect(frames, effect as EffectName);
      expect(turns.stop()).toBeGreaterThanOrEqual(frames.pages);
      expect(createHash('sha256').update(out.data).digest('hex')).toBe(hash);
    });
  }
});

describe('meme and poster pages', () => {
  /** Page `index` of `frames` as a strip of its own. */
  const page = (frames: Frames, index: number): Frames => {
    const bytes = frames.width * frames.pageHeight * 4;
    return {
      ...frames,
      data: Buffer.from(frames.data.subarray(index * bytes, (index + 1) * bytes)),
      pages: 1,
      delay: [frames.delay[index] ?? 0],
    };
  };
  const ops = {
    meme: (frames: Frames) => applyMeme(frames, 'top', 'bottom'),
    motivate: (frames: Frames) => applyMotivate(frames, 'TITLE', 'a line under it'),
  };

  for (const [name, apply] of Object.entries(ops)) {
    it(`${name} yields once per page and draws each page as it would alone`, async () => {
      const frames = strip(160, 120, 5);
      const yields = vi.mocked(yieldToLoop);
      yields.mockClear();
      const out = await apply(frames);
      expect(yields.mock.calls.length).toBeGreaterThanOrEqual(frames.pages);
      const outBytes = out.width * out.pageHeight * 4;
      for (let index = 0; index < frames.pages; index++) {
        const alone = await apply(page(frames, index));
        const drawn = out.data.subarray(index * outBytes, (index + 1) * outBytes);
        expect(drawn.equals(alone.data)).toBe(true);
      }
    });
  }
});
