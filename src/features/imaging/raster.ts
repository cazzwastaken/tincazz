import sharp from 'sharp';
import { limits } from './config.js';

/** A raw RGBA image (straight alpha). */
export interface Raster {
  data: Buffer;
  width: number;
  height: number;
}

/** Sharp's raw input description of a 4-channel image. */
export function rawInput(width: number, height: number) {
  return { raw: { width, height, channels: 4 as const } };
}

/** Pages processed by sharp at once: enough to use its thread pool without piling up buffers. */
const pageConcurrency = 4;

/**
 * Gives timers and I/O a turn of the event loop. Awaiting a resolved promise is not enough: it
 * only runs microtasks, so per-pixel JavaScript would still hold the loop until it is done.
 */
export const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Builds `count` pages of `page.width` x `page.pageHeight` into one strip, `pageConcurrency` at a
 * time, checking `signal` between batches. `render(index)` returns that page's raw RGBA. The
 * event loop gets a turn before each page starts, so JavaScript in `render` holds it for one page
 * at most (sharp work of the pages already started goes on in libvips's threads).
 */
export async function renderPages(
  page: { width: number; pageHeight: number },
  count: number,
  signal: AbortSignal | undefined,
  render: (index: number) => Promise<Buffer>,
): Promise<Buffer> {
  const bytes = page.width * page.pageHeight * 4;
  const data = Buffer.alloc(bytes * count);
  for (let start = 0; start < count; start += pageConcurrency) {
    signal?.throwIfAborted();
    const batch: Promise<void>[] = [];
    for (let index = start; index < Math.min(count, start + pageConcurrency); index++) {
      await yieldToLoop();
      const done = render(index).then((rendered) => {
        if (rendered.length !== bytes) throw new Error(`page of ${rendered.length} bytes`);
        rendered.copy(data, index * bytes);
      });
      // A page failing while the next one waits for its turn is reported by `Promise.all` below,
      // not as an unhandled rejection in between.
      done.catch(() => {});
      batch.push(done);
    }
    await Promise.all(batch);
  }
  signal?.throwIfAborted();
  return data;
}

/** Pango markup rendered to a raster, word-wrapped and centred in `width`. */
export async function renderTextRaster(
  markup: string,
  options: { font: string; fontfile?: string; width: number },
): Promise<Raster> {
  const { data, info } = await sharp({
    text: {
      text: markup,
      font: options.font,
      ...(options.fontfile === undefined ? {} : { fontfile: options.fontfile }),
      width: Math.max(1, options.width),
      align: 'centre',
      wrap: 'word-char',
      rgba: true,
      dpi: 72,
    },
  })
    .timeout({ seconds: limits.jobTimeoutMs / 1000 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Draws `src` over `dst` (both straight-alpha RGBA) with its top-left corner at `left`, `top` in
 * the page that starts at byte `offset` of `dst`. Parts outside the page are clipped.
 */
export function blendOver(
  dst: Buffer,
  page: { width: number; height: number; offset?: number },
  src: Raster,
  left: number,
  top: number,
): void {
  const offset = page.offset ?? 0;
  const x0 = Math.max(0, left);
  const x1 = Math.min(page.width, left + src.width);
  const y0 = Math.max(0, top);
  const y1 = Math.min(page.height, top + src.height);
  for (let y = y0; y < y1; y++) {
    let s = ((y - top) * src.width + (x0 - left)) * 4;
    let d = offset + (y * page.width + x0) * 4;
    for (let x = x0; x < x1; x++, s += 4, d += 4) {
      const sa = src.data[s + 3] ?? 0;
      if (sa === 0) continue;
      if (sa === 255) {
        // Copy the whole run of opaque pixels at once: a photo is one copy per row, not per pixel.
        let end = x + 1;
        while (end < x1 && src.data[s + (end - x) * 4 + 3] === 255) end++;
        const run = (end - x) * 4;
        src.data.copy(dst, d, s, s + run);
        s += run - 4;
        d += run - 4;
        x = end - 1;
        continue;
      }
      // Porter-Duff "over" with straight alpha.
      const da = ((dst[d + 3] ?? 0) * (255 - sa)) / 255;
      const outA = sa + da;
      for (let c = 0; c < 3; c++) {
        dst[d + c] = Math.round(((src.data[s + c] ?? 0) * sa + (dst[d + c] ?? 0) * da) / outA);
      }
      dst[d + 3] = Math.round(outA);
    }
  }
}
