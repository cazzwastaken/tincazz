import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  avatarDisc,
  encodeDrawn,
  type Frames,
  ImageJobs,
  ImagingError,
  messages,
  producePairImage,
  replyWithImage,
} from '../src/features/imaging/index.js';
import { makeGif, makePng } from './support/images.js';

const cdn = 'https://cdn.discordapp.com';

function flatFrames(width: number, height: number, pages: number): Frames {
  const data = Buffer.alloc(width * height * 4 * pages);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (i * 7) % 255;
    data[i + 1] = (i * 13) % 255;
    data[i + 2] = (i * 3) % 255;
    data[i + 3] = 255;
  }
  return {
    data,
    width,
    pageHeight: height,
    pages,
    delay: Array.from({ length: pages }, () => 50),
    loop: 0,
  };
}

const alphaAt = (raster: { data: Buffer; width: number }, x: number, y: number) =>
  raster.data[(y * raster.width + x) * 4 + 3];

describe('avatarDisc', () => {
  it('cuts an image to a disc: corners clear, centre opaque', async () => {
    const disc = await avatarDisc(await makePng({ width: 80, height: 40 }), 64);
    expect([disc.width, disc.height]).toEqual([64, 64]);
    expect(alphaAt(disc, 0, 0)).toBe(0);
    expect(alphaAt(disc, 63, 63)).toBe(0);
    expect(alphaAt(disc, 32, 32)).toBe(255);
  });

  it('uses the first frame of an animated avatar', async () => {
    const gif = await makeGif({ width: 32, height: 32, frames: 6, delay: 50, loop: 0 });
    const disc = await avatarDisc(gif, 48);
    expect(disc.data.length).toBe(48 * 48 * 4);
  });

  it('draws the placeholder for a missing or broken avatar', async () => {
    for (const input of [null, Buffer.from('not an image')]) {
      const disc = await avatarDisc(input, 40);
      expect([disc.width, disc.height]).toEqual([40, 40]);
      expect(alphaAt(disc, 20, 20)).toBe(255);
      expect(alphaAt(disc, 0, 0)).toBe(0);
    }
  });
});

describe('encodeDrawn', () => {
  it('returns the first rung that fits', async () => {
    const draw = vi.fn(async (scale: number) => flatFrames(Math.round(64 * scale), 32, 4));
    const result = await encodeDrawn(draw);
    expect(result.step).toBe(0);
    expect(result.pages).toBe(4);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('redraws smaller and halves frames until the GIF fits, drawing each scale once', async () => {
    const draw = vi.fn(async (scale: number) => flatFrames(Math.round(96 * scale), 96, 8));
    const full = await encodeDrawn(draw);
    draw.mockClear();
    const steps = [{ scale: 1 }, { scale: 0.5 }, { scale: 0.5, halve: true }] as const;
    // Too small for the full drawing: a smaller one wins.
    const result = await encodeDrawn(draw, { steps, maxBytes: full.gif.length - 1 });
    expect(result.step).toBeGreaterThan(0);
    expect(draw.mock.calls.map(([scale]) => scale)).toEqual([1, 0.5]);
  });

  it('throws outputTooBig when nothing fits', async () => {
    await expect(encodeDrawn(async () => flatFrames(16, 16, 2), { maxBytes: 10 })).rejects.toThrow(
      new ImagingError(messages.outputTooBig),
    );
  });
});

describe('producePairImage', () => {
  const gifOf = () =>
    sharp({ create: { width: 4, height: 4, channels: 4, background: '#f00' } })
      .gif()
      .toBuffer();

  it('downloads both avatars inside one job and hands them to the renderer', async () => {
    const png = await makePng({ width: 8, height: 8 });
    const fetch = vi.fn(async (_url: string) => new Response(new Uint8Array(png)));
    const render = vi.fn(async (_avatars: [Buffer | null, Buffer | null]) => ({
      gif: await gifOf(),
      step: 0,
    }));
    const result = await producePairImage(
      [`${cdn}/avatars/1/a.png`, `${cdn}/avatars/2/b.png`],
      render,
      { kind: 'pair', fileName: 'pair.gif', alt: 'Two pictures', userId: 'u1' },
      { fetch: fetch as never, jobs: new ImageJobs() },
    );
    expect('file' in result && result.file).toMatchObject({
      name: 'pair.gif',
      description: 'Two pictures',
    });
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      `${cdn}/avatars/1/a.png`,
      `${cdn}/avatars/2/b.png`,
    ]);
    const [avatars] = render.mock.calls[0] as [[Buffer, Buffer]];
    expect(avatars.map((a) => a?.length)).toEqual([png.length, png.length]);
  });

  it('downloads a shared avatar once, and never fetches a URL off the allowlist', async () => {
    const png = await makePng({ width: 8, height: 8 });
    const fetch = vi.fn(async (_url: string) => new Response(new Uint8Array(png)));
    const render = vi.fn(async (_avatars: [Buffer | null, Buffer | null]) => ({
      gif: await gifOf(),
      step: 0,
    }));
    const same = `${cdn}/avatars/1/a.png`;
    await producePairImage(
      [same, same],
      render,
      { kind: 'pair', fileName: 'p.gif', alt: 'Two pictures', userId: 'u2' },
      {
        fetch: fetch as never,
        jobs: new ImageJobs(),
      },
    );
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch.mockClear();
    await producePairImage(
      ['https://evil.example/a.png', same],
      render,
      { kind: 'pair', fileName: 'p.gif', alt: 'Two pictures', userId: 'u3' },
      { fetch: fetch as never, jobs: new ImageJobs() },
    );
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([same]);
    const [avatars] = render.mock.calls.at(-1) as [[Buffer | null, Buffer | null]];
    expect(avatars[0]).toBeNull();
  });

  it('a failed download becomes a placeholder, not an error', async () => {
    const fetch = vi.fn(async (_url: string) => new Response('nope', { status: 404 }));
    const render = vi.fn(async (_avatars: [Buffer | null, Buffer | null]) => ({
      gif: await gifOf(),
      step: 0,
    }));
    const result = await producePairImage(
      [`${cdn}/avatars/1/a.png`, `${cdn}/avatars/2/b.png`],
      render,
      { kind: 'pair', fileName: 'p.gif', alt: 'Two pictures', userId: 'u4' },
      { fetch: fetch as never, jobs: new ImageJobs() },
    );
    expect('file' in result).toBe(true);
    expect(render.mock.calls[0]?.[0]).toEqual([null, null]);
  });

  it('a timed-out job leaves no download rejection unhandled', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      // Both downloads hang until the job's signal aborts, then reject.
      const fetch = vi.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      const result = await producePairImage(
        [`${cdn}/avatars/1/a.png`, `${cdn}/avatars/2/b.png`],
        async () => ({ gif: await gifOf(), step: 0 }),
        { kind: 'pair', fileName: 'p.gif', alt: 'Two pictures', userId: 'u6' },
        { fetch: fetch as never, jobs: new ImageJobs({ timeoutMs: 20 }) },
      );
      expect('error' in result).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('an imaging error from the renderer is a user-safe error', async () => {
    const result = await producePairImage(
      [`${cdn}/avatars/1/a.png`, `${cdn}/avatars/1/a.png`],
      async () => {
        throw new ImagingError(messages.outputTooBig);
      },
      { kind: 'pair', fileName: 'p.gif', alt: 'Two pictures', userId: 'u5' },
      { fetch: (async () => new Response('x', { status: 404 })) as never, jobs: new ImageJobs() },
    );
    expect(result).toEqual({ error: messages.outputTooBig });
  });
});

describe('replyWithImage', () => {
  it('sends the content alongside the file when there is some', async () => {
    const editReply = vi.fn(async () => undefined);
    const file = { name: 'x.gif' } as never;
    await replyWithImage({ editReply } as never, async () => ({ file, content: 'hi' }));
    expect(editReply).toHaveBeenCalledWith({ files: [file], content: 'hi' });
    await replyWithImage({ editReply } as never, async () => ({ file }));
    expect(editReply).toHaveBeenLastCalledWith({ files: [file] });
  });
});
