import sharp from 'sharp';
import { ImagingError, messages } from './errors.js';
import { ensureFonts, messageFont, quoteFont } from './fonts.js';
import { type Frames, pageOf } from './frames.js';
import { blendOver, type Raster, renderTextRaster, yieldToLoop } from './raster.js';
import { escapeMarkup } from './text.js';

const minTitleSize = 12;

/**
 * Share of the decode limits the photo may use (`DecodeOptions.budget`). The poster's margins and
 * text (up to 0.8 of the photo's larger side) make a page up to about 2.5 times the photo's pixels
 * and 1.8 times its height, so a photo decoded at this share keeps the poster near the limits.
 */
export const motivateDecodeBudget = 0.4;

/**
 * Width of the photo inside a poster at most `posterWidth` wide (its margins included): decode at
 * it so the poster fits the rung.
 */
export function motivatePhotoWidth(posterWidth: number): number {
  let width = Math.round(posterWidth / 1.2);
  while (width > 1 && width + 2 * motivateLayout(width).margin > posterWidth) width--;
  return width;
}

/** Margins of a poster around a photo `width` wide: black margin, gap and white frame line. */
export function motivateLayout(width: number): { margin: number; gap: number; line: number } {
  return {
    margin: Math.max(12, Math.round(width * 0.1)),
    gap: Math.max(2, Math.round(width / 100)),
    line: Math.max(1, Math.round(width / 200)),
  };
}

async function posterText(
  top: string,
  bottom: string,
  width: number,
  titleSize: number,
): Promise<{ title: Raster; sub: Raster | null; spacing: number; height: number }> {
  const spacing = Math.round(titleSize * 0.08 * 1024);
  const title = await renderTextRaster(
    `<span foreground="white" letter_spacing="${spacing}">${escapeMarkup(top.toUpperCase())}</span>`,
    { font: quoteFont(titleSize), width },
  );
  const sub = bottom
    ? await renderTextRaster(`<span foreground="#dddddd">${escapeMarkup(bottom)}</span>`, {
        font: messageFont(Math.max(10, Math.round(titleSize * 0.42))),
        width,
      })
    : null;
  const between = sub ? Math.round(titleSize * 0.3) : 0;
  return {
    title,
    sub,
    spacing: between,
    height: title.height + between + (sub?.height ?? 0),
  };
}

/** A solid white rectangle outline of `line` px, drawn into a straight RGBA page. */
function frameLine(
  page: Buffer,
  pageWidth: number,
  box: { left: number; top: number; width: number; height: number },
  line: number,
) {
  const fill = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = Math.max(0, y0); y < y1; y++) {
      page.fill(255, (y * pageWidth + Math.max(0, x0)) * 4, (y * pageWidth + x1) * 4);
    }
  };
  const right = box.left + box.width;
  const bottom = box.top + box.height;
  fill(box.left, box.top, right, box.top + line);
  fill(box.left, bottom - line, right, bottom);
  fill(box.left, box.top, box.left + line, bottom);
  fill(right - line, box.top, right, bottom);
}

/**
 * A demotivational poster around every frame: a black canvas, the photo in a thin white frame and
 * the title (upper case, serif) with an optional smaller line under it. Takes sanitised text; the
 * text shrinks to fit and throws `messages.captionTooLong` when it cannot.
 */
export async function applyMotivate(
  frames: Frames,
  top: string,
  bottom: string,
  signal?: AbortSignal,
): Promise<Frames> {
  if (!top) throw new ImagingError(messages.emptyCaption);
  await ensureFonts();
  const { width: w, pageHeight: h } = frames;
  const { margin, gap, line } = motivateLayout(w);
  const width = w + 2 * margin;
  const maxTextHeight = Math.max(h, w) * 0.8;

  let titleSize = Math.min(72, Math.max(16, Math.round(width / 9)));
  let text = await posterText(top, bottom, w, titleSize);
  while (text.height > maxTextHeight) {
    titleSize = Math.floor(titleSize * 0.85);
    if (titleSize < minTitleSize) throw new ImagingError(messages.captionTooLong);
    signal?.throwIfAborted();
    text = await posterText(top, bottom, w, titleSize);
  }

  const textTop = margin + h + gap + line + Math.round(margin * 0.6);
  const pageHeight = textTop + text.height + Math.round(margin * 0.8);
  const page = { width, height: pageHeight };
  // One template page (black, the frame line, the text), copied under every frame's photo.
  const template = await sharp({
    create: { width, height: pageHeight, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
  })
    .raw()
    .toBuffer();
  frameLine(
    template,
    width,
    {
      left: margin - gap - line,
      top: margin - gap - line,
      width: w + 2 * (gap + line),
      height: h + 2 * (gap + line),
    },
    line,
  );
  blendOver(template, page, text.title, Math.round((width - text.title.width) / 2), textTop);
  if (text.sub) {
    const subTop = textTop + text.title.height + text.spacing;
    blendOver(template, page, text.sub, Math.round((width - text.sub.width) / 2), subTop);
  }

  const bytes = template.length;
  const data = Buffer.alloc(bytes * frames.pages);
  for (let index = 0; index < frames.pages; index++) {
    await yieldToLoop();
    if (index % 8 === 0) signal?.throwIfAborted();
    template.copy(data, index * bytes);
    blendOver(
      data,
      { ...page, offset: index * bytes },
      { data: pageOf(frames, index), width: w, height: h },
      margin,
      margin,
    );
  }
  return { ...frames, data, width, pageHeight, delay: [...frames.delay] };
}
