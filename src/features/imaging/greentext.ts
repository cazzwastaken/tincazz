import { setImmediate } from 'node:timers/promises';
import sharp, { type OverlayOptions } from 'sharp';
import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';
import { ensureFonts, messageFont } from './fonts.js';
import { budgetFrames, type FrameBudget, type Frames, fullBudget, sampleFrames } from './frames.js';
import { escapeMarkup } from './text.js';

const paper = '#ffffee';
const heading = '#800000';
const name = '#117743';
// A darker Yotsuba olive, for contrast at the smaller ladder sizes.
const quote = '#617917';
const composeBatchPages = 8;

/** Width and height caps for the left-hand thumbnail; the decoder keeps its aspect ratio. */
export function greentextPhotoBounds(width: number) {
  return { maxWidth: Math.floor(width * 0.38), maxHeight: Math.round(width * 0.56) };
}

interface Raster {
  data: Buffer;
  width: number;
  height: number;
}

async function renderText(
  markup: string,
  size: number,
  box: { width?: number; height?: number } = {},
): Promise<Raster> {
  const { data, info } = await sharp({
    text: { text: markup, font: messageFont(size), rgba: true, wrap: 'word-char', ...box },
  })
    .timeout({ seconds: limits.jobTimeoutMs / 1000 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function textOverlay(raster: Raster, left: number, top: number): OverlayOptions {
  return {
    input: raster.data,
    raw: { width: raster.width, height: raster.height, channels: 4 },
    left,
    top,
  };
}

function masthead(width: number, divider: number, padding: number): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${divider + 1}">
  <defs><linearGradient id="fade" x2="0" y2="1">
    <stop stop-color="#fed6af"/><stop offset="1" stop-color="${paper}"/>
  </linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#fade)"/>
  <rect x="${padding}" y="${divider}" width="${width - 2 * padding}" height="1" fill="#d9bfb7"/>
</svg>`);
}

/** Blit a thumbnail over the opaque paper without a second full-size strip or a resize. */
function blendPhoto(data: Buffer, offset: number, stride: number, photo: Frames, page: number) {
  const rowBytes = photo.width * 4;
  for (let y = 0; y < photo.pageHeight; y++) {
    let src = (page * photo.pageHeight + y) * rowBytes;
    const end = src + rowBytes;
    for (let dst = offset + y * stride; src < end; src += 4, dst += 4) {
      const alpha = photo.data[src + 3] ?? 0;
      if (alpha === 0) continue;
      for (let band = 0; band < 3; band++) {
        const color = photo.data[src + band] ?? 0;
        data[dst + band] =
          alpha === 255
            ? color
            : Math.round((color * alpha + (data[dst + band] ?? 0) * (255 - alpha)) / 255);
      }
    }
  }
}

/** Where everything on a post goes, and the text drawn: the page size before any frame is drawn. */
export interface GreentextLayout {
  padding: number;
  title: Raster;
  file: Raster;
  post: Raster;
  divider: number;
  fileTop: number;
  postTop: number;
  postLeft: number;
  pageHeight: number;
}

/**
 * Lays out a post `width` wide around a thumbnail of `photo`'s size: renders its text and works out
 * the page height, so the frames that fit the encode budget are known before any is drawn (the
 * size ladder asks at decode, `decodeCap` in `render.ts`). Throws `outputTooBig` when the text
 * cannot fit `limits.maxPageHeight`.
 */
export async function greentextLayout(
  text: string,
  width: number,
  photo: { width: number; pageHeight: number },
  signal?: AbortSignal,
): Promise<GreentextLayout> {
  signal?.throwIfAborted();
  await ensureFonts();
  signal?.throwIfAborted();

  const padding = Math.round(width * 0.023);
  const size = Math.max(11, Math.round(width / 32));
  const [title, file] = await Promise.all([
    renderText(`<span foreground="${heading}" weight="semibold">thread</span>`, size + 4),
    renderText(
      `<span foreground="${heading}">File: </span><span foreground="#0000ee" underline="single">image.gif</span>`,
      Math.max(10, size - 2),
    ),
  ]);
  signal?.throwIfAborted();

  const divider = title.height + padding * 2;
  const fileTop = divider + 1 + padding;
  const postTop = fileTop + file.height + Math.ceil(padding / 2);
  const postLeft = padding * 2 + photo.width;
  const column = width - postLeft - padding;
  // The frames kept fit the encode budget, far under the strip limit, so only the page height caps
  // the text.
  const textHeight = limits.maxPageHeight - postTop - padding;

  // The left-to-right mark keeps the literal quote marker at the start even on RTL lines.
  const body = escapeMarkup(text.replace(/^>/gm, '\u200e>'));
  const markup = `<span foreground="${name}" weight="semibold">Anonymous</span>\n<span foreground="${quote}">${body}</span>`;
  let post = await renderText(markup, size, { width: column });
  signal?.throwIfAborted();
  if (post.width > column || post.height > textHeight) {
    post = await renderText(markup, size, { width: column, height: textHeight });
    signal?.throwIfAborted();
    if (post.width > column || post.height > textHeight) {
      throw new ImagingError(messages.outputTooBig);
    }
  }

  const pageHeight = postTop + Math.max(photo.pageHeight, post.height) + padding;
  return { padding, title, file, post, divider, fileTop, postTop, postLeft, pageHeight };
}

/**
 * Draw one anonymous post, with pre-cleaned text and an aspect-fit thumbnail: one page per frame
 * of `photo` that fits the encode budget (`budget`) at the post's size, sampled evenly before any
 * is drawn (the size ladder's decode already keeps only those).
 */
export async function applyGreentext(
  photo: Frames,
  text: string,
  width: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  const layout = await greentextLayout(text, width, photo, signal);
  const { padding, title, file, post, divider, fileTop, postTop, postLeft, pageHeight } = layout;
  const kept = sampleFrames(photo, budgetFrames(width * pageHeight, budget));

  const template = await sharp({
    create: { width, height: pageHeight, channels: 4, background: paper },
  })
    .composite([
      { input: masthead(width, divider, padding), top: 0, left: 0 },
      textOverlay(title, Math.floor((width - title.width) / 2), padding),
      textOverlay(file, padding, fileTop),
      textOverlay(post, postLeft, postTop),
    ])
    .timeout({ seconds: limits.jobTimeoutMs / 1000 })
    .raw()
    .toBuffer();
  signal?.throwIfAborted();

  const data = kept.pages === 1 ? template : Buffer.allocUnsafe(template.length * kept.pages);
  const stride = width * 4;
  const photoOffset = postTop * stride + padding * 4;
  for (let page = 0; page < kept.pages; page++) {
    if (signal && page > 0 && page % composeBatchPages === 0) await setImmediate();
    signal?.throwIfAborted();
    const start = page * template.length;
    if (data !== template) template.copy(data, start);
    blendPhoto(data, start + photoOffset, stride, kept, page);
  }

  return { ...kept, data, width, pageHeight };
}
