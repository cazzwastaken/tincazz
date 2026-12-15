import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  applyEffect,
  applyMeme,
  applyMotivate,
  applyPipe,
  applyTemplate,
  type EffectName,
  type Frames,
  fullBudget,
  mapBytes,
  parsePipeChain,
  renderPages,
} from '../src/features/imaging/index.js';
import {
  forRowSlices,
  renderTextRaster,
  slicePixels,
  takeTurn,
  yieldToLoop,
} from '../src/features/imaging/raster.js';

// Counts the turns the modules take through the shared helper; it still yields as before. Text
// renders as before too, unless a test stands in glyphs of its own.
vi.mock('../src/features/imaging/raster.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/features/imaging/raster.js')>();
  return {
    ...actual,
    yieldToLoop: vi.fn(actual.yieldToLoop),
    renderTextRaster: vi.fn(actual.renderTextRaster),
  };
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
    hflip: '36dde94ffe8c461e8147234a27dfe2ca8346962678cbae0e01ba2238da5a81fa',
    vflip: 'b640f7b3340a42745270a5874c20d32b353e8051841c20701ece179d8f5f508f',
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
      // Meme takes its turns through `forRowSlices` (counted in 'glitch, meme and explode on
      // tall pages'), the poster through `yieldToLoop`.
      const yields = vi.mocked(yieldToLoop);
      yields.mockClear();
      const out = await apply(frames);
      if (name === 'motivate')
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

describe('row slices', () => {
  it('covers every row once, in slices of whole blocks of about slicePixels', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4096 }),
        fc.integer({ min: 1, max: 600 }),
        fc.integer({ min: 1, max: 40 }),
        async (width, height, align) => {
          const slices: [number, number][] = [];
          await forRowSlices(width, height, (start, end) => slices.push([start, end]), { align });
          expect(slices[0]?.[0]).toBe(0);
          expect(slices.at(-1)?.[1]).toBe(height);
          slices.forEach(([start, end], k) => {
            expect(end).toBeGreaterThan(start);
            if (k > 0) expect(start).toBe(slices[k - 1]?.[1]);
            expect(start % align).toBe(0);
            // over the size only when one block of rows is bigger
            if (end - start > align) expect((end - start) * width).toBeLessThanOrEqual(slicePixels);
          });
        },
      ),
      { numRuns: 100 },
    );
  });

  it('runs slices of work done at once in passes of the event loop of their own', async () => {
    let pass = 0;
    let running = true;
    const tick = () => {
      pass++;
      if (running) setImmediate(tick);
    };
    setImmediate(tick);
    const seen: number[] = [];
    // Three tall pages at once, as `renderPages` and two jobs do.
    await Promise.all(
      [0, 1, 2].map(() =>
        forRowSlices(512, 1024, () => {
          seen.push(pass);
        }),
      ),
    );
    await takeTurn();
    running = false;
    expect(seen).toHaveLength(3 * Math.ceil((512 * 1024) / slicePixels));
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe('per-pixel effects on tall pages', () => {
  // Pages of 512 x 300, over `slicePixels`, so each is done in two slices. The hashes are the
  // output of the page-at-a-time loops the slices replaced: slicing changed no byte.
  const golden: Record<string, string> = {
    hue: '926cf73d79419572f95dd2d8686ef202e688617c62a4010182df1061a0371bfd',
    posterize: 'a2cf8b3fd7e19a38b9a0b14ecec02b6b9e65ae2239de76b1a0927abe16be6bfa',
    vignette: 'd85994fd464c6129094328bae76f448baf9509dd27020cbf623cf59598b01e0b',
    dither: '575419eaacc354fb41e1c8298f2846e6dde2afc4a3877af0221f23e614b9505b',
    pixelate: '42ebf387bee38f56168469d14992880b73afa9387ee05b8d4a9b77dde0793cf6',
    rainbow: 'ef18f7789d682f230a3f6143901e94990dcf8b670a742ee27c21413e3cc6a8a2',
    invert: '3351b39db3195d89b48c6a64d9eda17ac056e6c54cd5a8805e0ea8f98d701fc7',
  };

  // Rows a slice of a 512 px page holds, and the slices each 512 x 300 page takes.
  const slicesPerPage = Math.ceil(300 / Math.floor(slicePixels / 512));

  for (const [effect, hash] of Object.entries(golden)) {
    it(`${effect} gives the event loop a turn per slice of a page and keeps its output`, async () => {
      const frames = strip(512, 300, 2);
      const turns = countTurns();
      const out = await applyEffect(frames, effect as EffectName);
      // A turn per slice of every page drawn (rainbow draws more pages than it is given, with a
      // turn of its own per page as well), which a page at a time would not reach.
      const perPage = effect === 'rainbow' ? slicesPerPage + 1 : slicesPerPage;
      expect(slicesPerPage).toBeGreaterThan(1);
      expect(turns.stop()).toBeGreaterThanOrEqual(perPage * out.pages);
      expect(createHash('sha256').update(out.data).digest('hex')).toBe(hash);
    });
  }

  it('jail draws a tall page in slices', async () => {
    const frames = strip(512, 1024, 2);
    const turns = countTurns();
    await applyTemplate(frames, { kind: 'jail' }, 512);
    // the wall's four octaves, then each page in slices
    expect(turns.stop()).toBeGreaterThanOrEqual(4 + frames.pages * ((512 * 1024) / slicePixels));
  });
});

describe('glitch, meme and explode on tall pages', () => {
  /**
   * Glyphs that do not depend on the fonts and Pango of the machine: white blobs of full and half
   * coverage, as wide as the text may be and a fixed height, so meme's hashes pin only its own
   * work (the outline and the blend).
   */
  const fakeGlyphs = async (_markup: string, options: { width: number }) => {
    const width = Math.min(options.width, 300);
    const height = 40;
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const a = (x * 7 + y * 13) % 11 < 4 ? 255 : (x + y) % 3 === 0 ? 128 : 0;
        data.fill(255, i, i + 3);
        data[i + 3] = a;
      }
    }
    return { data, width, height };
  };

  const ops = {
    glitch: (frames: Frames) => applyEffect(frames, 'glitch'),
    meme: (frames: Frames) => applyMeme(frames, 'top text', 'bottom text'),
    // Three frames of the pose, enough to cover the warp's map and light on a tall page.
    explode: (frames: Frames) =>
      applyEffect(frames, 'explode', {
        value: { kind: 'integer', amount: 10 },
        budget: { frames: 3 },
      }),
  };
  // The output of the page-at-a-time loops the slices replaced: slicing changed no byte.
  const golden: Record<keyof typeof ops, { still: string; gif: string }> = {
    glitch: {
      still: '1cfd3627d9a8ecbcfc87fe9d763e8fa1f606c8975f3592a7933f46e2b312e42a',
      gif: '652b1c6c83e63880eadced67e74cf292a17abae4d8c11855a4f455b859a97ff4',
    },
    meme: {
      still: '1ec9ed5df6c0ef0cdd9a898878632ef1b3f190befc9cd424aeb09423bc3e42c3',
      gif: 'd1a2c0842854526daab543f15a12923d6538cb614d55ade16a884f6925a42ca1',
    },
    explode: {
      still: 'e6a640de95e212175dda67727851ea4f2583167cc0231c67d5cf8284467a0a5f',
      gif: '3d5017625963691dc51fefe848216e5add74e36ca2bc7340d7ac1b46a71e2b79',
    },
  };
  // A 512 x 2048 still and a three-frame 512 x 300 GIF, each page over `slicePixels`.
  const sources = { still: [512, 2048, 1], gif: [512, 300, 3] } as const;

  for (const [name, apply] of Object.entries(ops) as [keyof typeof ops, typeof ops.meme][]) {
    for (const [kind, [width, height, pages]] of Object.entries(sources) as [
      keyof typeof sources,
      (typeof sources)[keyof typeof sources],
    ][]) {
      it(`${name} gives the event loop a turn per slice of a ${kind}'s page and keeps its output`, async () => {
        vi.mocked(renderTextRaster).mockImplementation(fakeGlyphs);
        try {
          const turns = countTurns();
          const out = await apply(strip(width, height, pages));
          const taken = turns.stop();
          expect(createHash('sha256').update(out.data).digest('hex')).toBe(golden[name][kind]);
          // A turn per slice of every page drawn, which a page at a time would not reach.
          const slices = Math.ceil(height / Math.floor(slicePixels / width));
          expect(slices).toBeGreaterThan(1);
          expect(taken).toBeGreaterThanOrEqual(slices * out.pages);
        } finally {
          vi.mocked(renderTextRaster).mockReset();
        }
      });
    }
  }
});

describe('pipes', () => {
  const steps = (text: string) => {
    const parsed = parsePipeChain(text);
    if ('error' in parsed) throw new Error(parsed.error);
    return parsed.steps;
  };

  it('take each step in slices, as the effects alone do, and keep their output', async () => {
    const frames = strip(512, 300, 2);
    const chain = steps('invert > hue 90 > posterize 3');
    let expected = frames;
    for (const step of chain) {
      expected = await applyEffect(expected, step.effect, { value: step.value });
    }
    const turns = countTurns();
    const out = await applyPipe(frames, chain, { maxWidth: 512, budget: fullBudget });
    const slicesPerPage = Math.ceil(300 / Math.floor(slicePixels / 512));
    expect(turns.stop()).toBeGreaterThanOrEqual(chain.length * slicesPerPage * frames.pages);
    expect(out.data.equals(expected.data)).toBe(true);
  });

  it('give the event loop a turn between steps that copy frames without one', async () => {
    // reverse, jumble and boomerang pick and copy whole pages with no turn of their own.
    const chain = steps('reverse > jumble > boomerang > reverse > jumble');
    const frames = strip(64, 48, 12);
    const order: string[] = [];
    let seen = 0;
    const out = await applyPipe(frames, chain, { maxWidth: 512, budget: fullBudget }, () => {
      const step = seen++;
      order.push(`step ${step}`);
      setImmediate(() => order.push(`turn after ${step}`));
    });
    expect(out.pages).toBe(22);
    // Each step after the first starts only once the loop has had a turn.
    for (let step = 0; step < chain.length - 1; step++) {
      expect(order.indexOf(`turn after ${step}`)).toBeLessThan(order.indexOf(`step ${step + 1}`));
    }
  });
});
