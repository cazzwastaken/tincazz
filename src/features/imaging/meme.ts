import { ImagingError, messages } from './errors.js';
import { captionFont, captionFontFile, ensureFonts } from './fonts.js';
import type { Frames } from './frames.js';
import { blendOver, forRowSlices, type Raster, renderTextRaster } from './raster.js';
import { escapeMarkup } from './text.js';

const minSize = 12;

/**
 * Points within `radius` of the origin, the brush of the text outline, as offsets into a
 * `rowLength`-wide mask.
 */
function disc(radius: number, rowLength: number): Int32Array {
  const points: number[] = [];
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++) {
      if (x * x + y * y <= radius * radius + radius) points.push(y * rowLength + x);
    }
  }
  return Int32Array.from(points);
}

/**
 * Upper-case white text with a black outline (Barlow Condensed Black, the Impact look), wrapped
 * to `width` including the outline. The outline and the blend run in slices of rows
 * (`forRowSlices`).
 */
export async function outlinedText(
  text: string,
  size: number,
  width: number,
  signal?: AbortSignal,
): Promise<Raster> {
  const radius = Math.max(1, Math.round(size / 12));
  const glyphs = await renderTextRaster(
    `<span foreground="white">${escapeMarkup(text.toUpperCase())}</span>`,
    { font: captionFont(size), fontfile: captionFontFile, width: width - 2 * radius },
  );
  const outWidth = glyphs.width + 2 * radius;
  const outHeight = glyphs.height + 2 * radius;
  const outline = new Uint8Array(outWidth * outHeight);
  const brush = disc(radius, outWidth);
  // Each glyph pixel stamps the whole brush, so a row costs its pixels and its stamps: slices are
  // sized by the average row's.
  let covered = 0;
  for (let i = 3; i < glyphs.data.length; i += 4) if (glyphs.data[i] !== 0) covered++;
  const rowCost = glyphs.width + (covered * brush.length) / Math.max(1, glyphs.height);
  await forRowSlices(
    Math.ceil(rowCost),
    glyphs.height,
    (from, to) => {
      for (let y = from; y < to; y++) {
        for (let x = 0; x < glyphs.width; x++) {
          const a = glyphs.data[(y * glyphs.width + x) * 4 + 3] ?? 0;
          if (a === 0) continue;
          const centre = (y + radius) * outWidth + x + radius;
          for (let k = 0; k < brush.length; k++) {
            const i = centre + (brush[k] ?? 0);
            if (a > (outline[i] ?? 0)) outline[i] = a;
          }
        }
      }
    },
    { signal },
  );
  const data = Buffer.alloc(outWidth * outHeight * 4);
  await forRowSlices(
    outWidth,
    outHeight,
    (from, to) => {
      for (let y = from; y < to; y++) {
        for (let x = 0; x < outWidth; x++) {
          const gx = x - radius;
          const gy = y - radius;
          const inside = gx >= 0 && gy >= 0 && gx < glyphs.width && gy < glyphs.height;
          const t = inside ? (glyphs.data[(gy * glyphs.width + gx) * 4 + 3] ?? 0) / 255 : 0;
          const o = (outline[y * outWidth + x] ?? 0) / 255;
          // White glyphs over the black outline.
          const a = t + o * (1 - t);
          if (a === 0) continue;
          const i = (y * outWidth + x) * 4;
          const c = Math.round((255 * t) / a);
          data[i] = c;
          data[i + 1] = c;
          data[i + 2] = c;
          data[i + 3] = Math.round(a * 255);
        }
      }
    },
    { signal },
  );
  return { data, width: outWidth, height: outHeight };
}

/** The text at the largest size (from about a seventh of the width) that fits `maxHeight`. */
async function fittedText(
  text: string,
  width: number,
  maxHeight: number,
  signal: AbortSignal | undefined,
): Promise<Raster> {
  let size = Math.min(96, Math.max(16, Math.round(width / 7)));
  for (;;) {
    const raster = await outlinedText(text, size, width, signal);
    if (raster.height <= maxHeight) return raster;
    size = Math.floor(size * 0.85);
    if (size < minSize) throw new ImagingError(messages.captionTooLong);
  }
}

/**
 * Classic meme text over every frame: `top` along the top edge and `bottom` along the bottom, in
 * upper case. Either may be empty, not both. Takes sanitised text.
 */
export async function applyMeme(
  frames: Frames,
  top: string,
  bottom: string,
  signal?: AbortSignal,
): Promise<Frames> {
  if (!top && !bottom) throw new ImagingError(messages.emptyCaption);
  await ensureFonts();
  const { width, pageHeight } = frames;
  const pad = Math.max(4, Math.round(width * 0.03));
  const maxHeight = Math.floor(pageHeight * (top && bottom ? 0.38 : 0.45));
  const page = { width, height: pageHeight };

  const overlay = Buffer.alloc(width * pageHeight * 4);
  if (top) {
    const raster = await fittedText(top, width - 2 * pad, maxHeight, signal);
    blendOver(overlay, page, raster, Math.round((width - raster.width) / 2), pad);
  }
  signal?.throwIfAborted();
  if (bottom) {
    const raster = await fittedText(bottom, width - 2 * pad, maxHeight, signal);
    const y = pageHeight - pad - raster.height;
    blendOver(overlay, page, raster, Math.round((width - raster.width) / 2), y);
  }

  const data = Buffer.alloc(frames.data.length);
  frames.data.copy(data);
  // The overlay goes over each page a slice of rows at a time: the rows of the page and of the
  // overlay line up, so each slice is a blend of its own.
  const row = width * 4;
  for (let index = 0; index < frames.pages; index++) {
    await forRowSlices(
      width,
      pageHeight,
      (from, to) => {
        const layer = { data: overlay.subarray(from * row, to * row), width, height: to - from };
        const rows = { width, height: to - from, offset: index * overlay.length + from * row };
        blendOver(data, rows, layer, 0, 0);
      },
      { signal },
    );
  }
  return { ...frames, data, delay: [...frames.delay] };
}
