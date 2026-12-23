import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  aiChat,
  buildRequestBody,
  isShowableImage,
  pickImages,
  promptBytes,
} from '../src/features/ai-chat/index.js';
import { checkUrl } from '../src/features/imaging/index.js';

const cdn = (name: string) => `https://cdn.discordapp.com/attachments/1/2/${name}`;
const png = (name: string, extra = {}) => ({
  name,
  url: cdn(name),
  contentType: 'image/png',
  size: 1000,
  ...extra,
});

describe('showable images', () => {
  it('accepts a small picture of a known type on the Discord CDN', () => {
    expect(isShowableImage(png('a.png'))).toBe(true);
    expect(isShowableImage(png('a.jpg', { contentType: 'image/jpeg; charset=binary' }))).toBe(true);
    expect(isShowableImage(png('a.webp', { contentType: 'IMAGE/WEBP' }))).toBe(true);
  });

  it.each([
    ['another host', png('a.png', { url: 'https://evil.example/a.png' })],
    ['plain http', png('a.png', { url: 'http://cdn.discordapp.com/a.png' })],
    ['an internal address', png('a.png', { url: 'https://127.0.0.1/a.png' })],
    ['a pdf', png('a.pdf', { contentType: 'application/pdf' })],
    ['svg', png('a.svg', { contentType: 'image/svg+xml' })],
    ['no content type', png('a.png', { contentType: null })],
    ['a huge file', png('a.png', { size: aiChat.vision.maxBytes + 1 })],
    ['no url', png('a.png', { url: null })],
  ])('refuses %s', (_label, file) => {
    expect(isShowableImage(file)).toBe(false);
  });

  it('never shows a URL the imaging allowlist refuses (property)', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.webUrl(), fc.string({ maxLength: 80 })), (url) => {
        const file = { url, contentType: 'image/png', size: 10 };
        const allowed = checkUrl(url);
        if (!allowed.ok || allowed.kind !== 'media') expect(isShowableImage(file)).toBe(false);
      }),
    );
  });

  it('picks at most the limit, in order, across lists', () => {
    const urls = pickImages(
      [png('1.png'), png('x.txt', { contentType: 'text/plain' })],
      [png('2.png'), png('3.png'), png('4.png')],
    );
    expect(urls).toEqual([cdn('1.png'), cdn('2.png'), cdn('3.png')]);
    expect(urls).toHaveLength(aiChat.vision.maxImages);
  });

  it('never returns a URL that is not an https Discord CDN one (property)', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            url: fc.oneof(fc.webUrl(), fc.string()),
            contentType: fc.constantFrom('image/png', 'text/html', null),
            size: fc.nat(20_000_000),
          }),
          { maxLength: 8 },
        ),
        (files) => {
          const urls = pickImages(files);
          expect(urls.length).toBeLessThanOrEqual(aiChat.vision.maxImages);
          for (const url of urls) {
            expect(url.startsWith('https://')).toBe(true);
            expect(new URL(url).hostname).toMatch(/discordapp\.(com|net)$/);
          }
        },
      ),
    );
  });
});

describe('request with pictures', () => {
  it('sends plain text without pictures, and text plus image parts with them', () => {
    expect(buildRequestBody('m', 'q').messages.at(-1)?.content).toBe('q');
    const withImages = buildRequestBody('m', 'what is this?', { images: [cdn('a.png')] });
    expect(withImages.messages.at(-1)?.content).toEqual([
      { type: 'text', text: 'what is this?' },
      { type: 'image_url', image_url: { url: cdn('a.png') } },
    ]);
  });

  it('reserves tokens for every picture', () => {
    expect(promptBytes('q', { images: [cdn('a.png'), cdn('b.png')] })).toBe(
      promptBytes('q') + 2 * aiChat.vision.tokensPerImage,
    );
  });
});
