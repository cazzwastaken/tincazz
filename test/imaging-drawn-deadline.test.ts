import { describe, expect, it, vi } from 'vitest';
import { limits } from '../src/features/imaging/config.js';
import type { Frames } from '../src/features/imaging/frames.js';
import { ImageJobs } from '../src/features/imaging/jobs.js';

// Records the time each encode was given, then encodes for real.
const encodes = vi.hoisted(() => [] as { pixels: number; timeoutMs: number | undefined }[]);
vi.mock('../src/features/imaging/encode.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/features/imaging/encode.js')>();
  return {
    ...actual,
    encodeGif: async (frames: Frames, tuning?: object, timeoutMs?: number) => {
      encodes.push({ pixels: frames.width * frames.pageHeight * frames.pages, timeoutMs });
      return actual.encodeGif(frames, tuning, timeoutMs);
    },
  };
});

const { encodeDrawn, producePairImage } = await import('../src/features/imaging/index.js');
const { encodeQuoteFrames } = await import('../src/features/imaging/quote.js');

function frames(width: number, height: number, pages: number): Frames {
  return {
    data: Buffer.alloc(width * height * 4 * pages, 128),
    width,
    pageHeight: height,
    pages,
    delay: Array.from({ length: pages }, () => 50),
    loop: 0,
  };
}

describe('drawn encodes and the job deadline', () => {
  it('encodeDrawn and encodeQuoteFrames encode with the time left, the job timeout without one', async () => {
    encodes.length = 0;
    // far enough that a loaded machine never eats into the margin checked below
    const deadline = performance.now() + 60_000;
    await encodeDrawn(async () => frames(16, 16, 2), { deadline });
    await encodeQuoteFrames(frames(16, 16, 2), limits.outputBytes, undefined, deadline);
    await encodeDrawn(async () => frames(16, 16, 2));
    const [drawn, quote, none] = encodes;
    for (const timed of [drawn, quote]) {
      expect(timed?.timeoutMs).toBeGreaterThan(30_000);
      expect(timed?.timeoutMs).toBeLessThanOrEqual(60_000);
    }
    expect(none?.timeoutMs).toBeUndefined();
  });

  it('encodeDrawn samples frames over the encode budget before encoding', async () => {
    encodes.length = 0;
    // 512 x 512 x 40 is 10.5 million pixels, over the 8 million budget: 30 frames are kept
    const result = await encodeDrawn(async () => frames(512, 512, 40));
    expect(result.pages).toBe(30);
    expect(encodes[0]?.pixels).toBeLessThanOrEqual(limits.encodePixels);
  });

  it("producePairImage hands the renderer the job's deadline", async () => {
    const jobs = new ImageJobs({ timeoutMs: 7000 });
    const before = performance.now();
    let given: number | undefined;
    await producePairImage(
      ['https://example.com/a.png', 'https://example.com/b.png'],
      async (_avatars, _signal, deadline) => {
        given = deadline;
        return encodeDrawn(async () => frames(8, 8, 1), { deadline });
      },
      { kind: 'pair', fileName: 'pair.gif', alt: 'Two pictures', userId: 'u1' },
      { fetch: (async () => new Response(null, { status: 404 })) as never, jobs },
    );
    expect(given).toBeGreaterThanOrEqual(before + 7000);
    expect(given).toBeLessThanOrEqual(performance.now() + 7000);
  });
});
