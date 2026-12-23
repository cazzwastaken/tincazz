import * as fc from 'fast-check';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  aiChat,
  inlinePicture,
  inlinePictures,
  messagePictures,
} from '../src/features/ai-chat/index.js';
import { checkUrl } from '../src/features/imaging/index.js';

const cdn = (name: string) => `https://cdn.discordapp.com/attachments/1/2/${name}`;
const serving = (body: Buffer | string, init?: ResponseInit) =>
  vi.fn(async () => new Response(body, init)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
const decoded = async (dataUrl: string) =>
  sharp(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')).metadata();

let wide: Buffer;
let clear: Buffer;
let animated: Buffer;

beforeAll(async () => {
  wide = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: '#0a0' } })
    .png()
    .toBuffer();
  clear = await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();
  // Two 4x4 frames, blue then red, joined into an animated GIF.
  const frame = (background: string) =>
    sharp({ create: { width: 4, height: 4, channels: 3, background } })
      .png()
      .toBuffer();
  animated = await sharp([await frame('#00f'), await frame('#f00')], { join: { animated: true } })
    .gif()
    .toBuffer();
  expect((await sharp(animated, { animated: true }).metadata()).pages).toBe(2);
});

describe('inlinePicture', () => {
  it('scales a large picture down to the longest side and sends it as JPEG', async () => {
    const picture = await inlinePicture(cdn('wide.png'), serving(wide));
    expect(picture.source).toBe(cdn('wide.png'));
    expect(picture.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
    const meta = await decoded(picture.dataUrl);
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(aiChat.vision.maxSide);
    expect(meta.height).toBe(Math.round((aiChat.vision.maxSide * 1000) / 3000));
  });

  it('puts a transparent picture on white and takes one frame of an animation', async () => {
    const flat = await decoded((await inlinePicture(cdn('c.png'), serving(clear))).dataUrl);
    expect(flat.hasAlpha).toBe(false);
    const gif = await decoded((await inlinePicture(cdn('a.gif'), serving(animated))).dataUrl);
    expect(gif.pages ?? 1).toBe(1);
    // One frame, not the frames stacked into a tall strip.
    expect([gif.width, gif.height]).toEqual([4, 4]);
  });

  it('refuses bytes that are not a picture, whatever the name says', async () => {
    await expect(inlinePicture(cdn('x.png'), serving('<html>hi</html>'))).rejects.toThrow();
  });

  it('never fetches a URL off the allowlist', async () => {
    const fetcher = serving(wide);
    await expect(inlinePicture('https://evil.example/x.png', fetcher)).rejects.toThrow();
    await expect(inlinePicture('http://cdn.discordapp.com/x.png', fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses a redirect off the allowlist', async () => {
    const fetcher = serving('', {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest' },
    });
    await expect(inlinePicture(cdn('x.png'), fetcher)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('refuses a picture too large to decode safely', async () => {
    const huge = await sharp({
      create: { width: 5000, height: 5000, channels: 3, background: '#fff' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    // A tiny file that would expand past the pixel limit.
    expect(huge.length).toBeLessThan(aiChat.vision.maxBytes);
    await expect(inlinePicture(cdn('huge.png'), serving(huge))).rejects.toThrow();
  });
});

describe('inlinePictures', () => {
  it('keeps the pictures that loaded, in order, and counts the rest', async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) =>
      String(input instanceof Request ? input.url : input).includes('bad')
        ? new Response('nope', { status: 404 })
        : new Response(clear),
    ) as unknown as typeof fetch;
    const { loaded, failed } = await inlinePictures(
      [cdn('a.png'), cdn('bad.png'), cdn('b.png')],
      fetcher,
    );
    expect(loaded.map((p) => p.source)).toEqual([cdn('a.png'), cdn('b.png')]);
    expect(failed).toBe(1);
  });
});

describe('messagePictures', () => {
  it('takes attachments, then link previews by their Discord proxy, then stickers', () => {
    expect(
      messagePictures({
        attachments: {
          values: () => [
            { url: cdn('a.png'), contentType: 'image/png' },
            { url: cdn('b.txt'), contentType: 'text/plain' },
          ],
        },
        embeds: [
          {
            image: {
              url: 'https://example.com/i.png',
              proxyURL: 'https://images-ext-2.discordapp.net/external/i.png',
            },
            thumbnail: { url: 'https://media.tenor.com/t.gif' },
          },
          { thumbnail: { url: 'https://example.com/t.png', proxyURL: null } },
        ],
        stickers: {
          values: () => [
            { url: 'https://media.discordapp.net/stickers/1.png', format: 1 },
            { url: 'https://media.discordapp.net/stickers/2.json', format: 3 },
          ],
        },
      }),
    ).toEqual([
      cdn('a.png'),
      'https://images-ext-2.discordapp.net/external/i.png',
      'https://media.tenor.com/t.gif',
      'https://media.discordapp.net/stickers/1.png',
    ]);
  });

  it('only ever returns allowlisted media URLs (property)', async () => {
    const anyUrl = fc.oneof(fc.webUrl(), fc.string(), fc.constant(cdn('x.png')));
    const part = fc.record({ url: fc.option(anyUrl), proxyURL: fc.option(anyUrl) });
    await fc.assert(
      fc.property(
        fc.array(fc.record({ image: fc.option(part), thumbnail: fc.option(part) })),
        fc.array(fc.record({ url: anyUrl, format: fc.integer({ min: 1, max: 4 }) })),
        (embeds, stickers) => {
          for (const url of messagePictures({ embeds, stickers: { values: () => stickers } })) {
            const checked = checkUrl(url);
            expect(checked.ok && checked.kind === 'media').toBe(true);
          }
        },
      ),
    );
  });
});
