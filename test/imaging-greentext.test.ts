import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { limits, renderImage } from '../src/features/imaging/index.js';
import { makeGif, makePng, pixelAt } from './support/images.js';

async function readGif(gif: Buffer) {
  const image = sharp(gif, { animated: true });
  const { format, delay, loop, pages = 1, pageHeight } = await image.metadata();
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return {
    data,
    width: info.width,
    pageHeight: pageHeight ?? info.height,
    format,
    delay,
    loop,
    pages,
  };
}

function inkBounds(
  { data, width, pageHeight }: { data: Buffer; width: number; pageHeight: number },
  matches: (r: number, g: number, b: number) => boolean,
  page = 0,
) {
  let left = width;
  let top = pageHeight;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < pageHeight; y++) {
    let offset = (page * pageHeight + y) * width * 4;
    for (let x = 0; x < width; x++, offset += 4) {
      if (!matches(data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left) throw new Error('Expected color not found');
  return { left, top, right, bottom };
}

const isBlue = (r: number, g: number, b: number) => r < 65 && g > 75 && g < 155 && b > 180;
const isCream = (r: number, g: number, b: number) => r > 245 && g > 245 && b > 225 && b < g;
const isOlive = (r: number, g: number, b: number) =>
  r > 75 && r < 145 && g > r && g < 160 && b < 65;

const text = '> one photo\n> two lines of text';

describe('greentext GIF', () => {
  it('puts the full photo beside the olive text and blends it into the cream post', async () => {
    const source = await sharp(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="360" height="90">
        <path fill="#1667d6" d="M0 0h90v90H0z"/>
        <path fill="#1667d6" fill-opacity="0.5" d="M90 0h90v90H90z"/>
        <path fill="#8a20ca" d="M270 0h90v90H270z"/>
      </svg>`),
    )
      .png()
      .toBuffer();
    const result = await renderImage(source, { kind: 'greentext', text });
    const card = await readGif(result.gif);
    expect(card.format).toBe('gif');
    expect(card.pages).toBe(1);

    const maroon = inkBounds(card, (r, g, b) => r > 95 && r < 160 && g < 45 && b < 45);
    const author = inkBounds(card, (r, g, b) => r < 65 && g > 90 && g < 150 && b > 45 && b < 115);
    const quote = inkBounds(card, isOlive);
    const blue = inkBounds(card, isBlue);
    const violet = inkBounds(card, (r, g, b) => r > 110 && r < 165 && g < 65 && b > 170);
    const y = Math.floor((blue.top + blue.bottom) / 2);
    const photoWidth = violet.right - blue.left + 1;
    const photoHeight = blue.bottom - blue.top + 1;
    expect(maroon.bottom).toBeLessThan(blue.top);
    expect(author.bottom).toBeLessThan(quote.top);
    expect(violet.right).toBeLessThan(quote.left);
    expect(photoWidth / photoHeight).toBeCloseTo(4, 0);

    const blendX = blue.left + Math.round(photoWidth * (3 / 8));
    const [r, g, b] = pixelAt(card, 0, blendX, y);
    expect(r).toBeGreaterThan(115);
    expect(r).toBeLessThan(165);
    expect(g).toBeGreaterThan(155);
    expect(g).toBeLessThan(200);
    expect(b).toBeGreaterThan(215);
    const transparentX = blue.left + Math.round(photoWidth * (5 / 8));
    expect(isCream(...pixelAt(card, 0, transparentX, y))).toBe(true);
    expect(isCream(...pixelAt(card, 0, card.width - 1, card.pageHeight - 1))).toBe(true);
    expect(card.data[(y * card.width + transparentX) * 4 + 3]).toBe(255);
  });

  it('keeps frame timing and order for a one-pixel-wide portrait thumbnail', async () => {
    const source = await makeGif({
      width: 16,
      height: 4096,
      frames: 3,
      delay: [40, 90, 150],
      loop: 3,
      colors: [
        [22, 103, 214],
        [210, 45, 40],
        [38, 185, 108],
      ],
    });
    const result = await renderImage(source, { kind: 'greentext', text });
    const card = await readGif(result.gif);
    const { pages, delay, loop } = card;
    expect({ pages, delay, loop }).toEqual({ pages: 3, delay: [40, 90, 150], loop: 3 });
    const photo = inkBounds(card, isBlue);
    const width = photo.right - photo.left + 1;
    const height = photo.bottom - photo.top + 1;
    expect(height).toBeGreaterThan(width * 100);
    expect(height).toBeLessThan(card.width);
    const y = Math.floor((photo.top + photo.bottom) / 2);
    expect(pixelAt(card, 1, photo.left, y)[0]).toBeGreaterThan(180);
    expect(pixelAt(card, 2, photo.left, y)[1]).toBeGreaterThan(160);
    expect(card.width * card.pageHeight * card.pages).toBeLessThanOrEqual(limits.maxStripPixels);
  });

  it('wraps an unbroken Unicode line and treats markup and ampersands as literal text', async () => {
    const source = await makePng({ width: 180, height: 80 });
    const text = `> ${'Ж'.repeat(550)}\n\n> <span foreground="#ff00ff">猫 & λ</span>`;
    const result = await renderImage(source, { kind: 'greentext', text });
    const card = await readGif(result.gif);
    const quote = inkBounds(card, isOlive);
    expect(quote.bottom - quote.top).toBeGreaterThan(250);
    expect(quote.right).toBeLessThan(card.width - 1);
    expect(card.pageHeight).toBeLessThanOrEqual(limits.maxPageHeight);
  });

  it('shrinks the canvas, not just the thumbnail, to reach the output byte limit', async () => {
    const source = await makePng({ width: 32, height: 32 });
    const op = {
      kind: 'greentext',
      text: '> the picture is small, but the whole post can shrink',
    } as const;
    const full = await renderImage(source, op);
    const maxBytes = Math.floor(full.gif.length * 0.89);
    const small = await renderImage(source, op, { maxBytes });
    const card = await readGif(small.gif);
    expect(card.width).toBeLessThan(full.width);
    expect(small.gif.length).toBeLessThanOrEqual(maxBytes);
    expect(inkBounds(card, isOlive).right).toBeLessThan(card.width);
  });
});
