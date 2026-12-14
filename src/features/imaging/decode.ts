import sharp, { type Metadata } from 'sharp';
import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';
import { type Frames, sampleGroups } from './frames.js';

/** Most source pages decoded per sharp call: bounds memory on long animations. */
const maxChunkPages = 25;
/** Browsers and Discord play a missing delay, or one of 10 ms or less, at this speed. */
const defaultDelayMs = 100;
const playedDelay = (ms: number | undefined) =>
  ms === undefined || ms <= 10 ? defaultDelayMs : ms;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export type DecodeOptions = {
  maxWidth: number;
  signal?: AbortSignal;
  /**
   * Share (0-1] of `limits.maxPageHeight` and `limits.maxStripPixels` the decoded frames may use,
   * for an op whose output is much larger than its source (a poster around the photo). Default 1.
   */
  budget?: number;
  /**
   * Most frames the op can use from pages of the decoded size (an op that caps its output frames),
   * so the strip only keeps those (sampled like the strip cap): it trims the frames kept, not the
   * pages read, which every page still is.
   */
  maxFrames?: (width: number, pageHeight: number) => number;
  /**
   * Only the pages that start in the first `firstMs` ms of an animation are decoded (an op that
   * plays only its start), so the rest is never read.
   */
  firstMs?: number;
} & ({ upscale?: boolean; maxHeight?: never } | { maxHeight: number; upscale?: never });

/**
 * Decode into a strip at the working size (see {@link decodeGeometry}). With `maxHeight`, fit a
 * thumbnail instead: no upscaling or minimum width. An aborted signal stops between chunks and
 * throws its reason. Frames over the cap are sampled evenly with their delays summed.
 */
export async function decodeFrames(input: Buffer, options: DecodeOptions): Promise<Frames> {
  try {
    return await decode(input, options);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (error instanceof ImagingError) throw error;
    throw new ImagingError(messages.notImage);
  }
}

/** Source size from the header probe: a single page is measured after EXIF orientation. */
function sourceSize(head: Metadata) {
  const pages = head.pages ?? 1;
  if (pages === 1) {
    return { width: head.autoOrient.width, pageHeight: head.autoOrient.height, pages };
  }
  return { width: head.width, pageHeight: head.pageHeight ?? head.height, pages };
}

/** Whether a probed source is over the per-frame, page count or total decode budget. */
export function sourceTooLarge(source: { width: number; pageHeight: number; pages: number }) {
  return (
    source.width > limits.maxSourceSide ||
    source.pageHeight > limits.maxSourceSide ||
    source.pages > limits.maxSourcePages ||
    source.width * source.pageHeight * source.pages > limits.maxSourcePixels
  );
}

/**
 * Working size at the given width and height caps, keeping the aspect ratio. Overlays enlarge
 * small images to `limits.minWidth`. Plain conversion keeps small images at their original size.
 */
export function decodeGeometry(
  srcWidth: number,
  srcPageHeight: number,
  maxWidth: number,
  upscale = true,
  maxPageHeight: number = limits.maxPageHeight,
) {
  let width = upscale ? clamp(srcWidth, limits.minWidth, maxWidth) : Math.min(srcWidth, maxWidth);
  if ((srcPageHeight * width) / srcWidth > maxPageHeight) {
    width = Math.floor((srcWidth * maxPageHeight) / srcPageHeight);
  }
  const minWidth = upscale ? limits.minPageWidth : Math.min(srcWidth, limits.minPageWidth);
  if (width < minWidth) throw new ImagingError(messages.tooManyPixels);
  const pageHeight = Math.max(1, Math.round((srcPageHeight * width) / srcWidth));
  return { width, pageHeight };
}

/** Pages per decode call so one chunk at the working size stays within `limits.maxStripPixels`. */
export function decodeChunkPages(width: number, pageHeight: number): number {
  return clamp(Math.floor(limits.maxStripPixels / (width * pageHeight)), 1, maxChunkPages);
}

function thumbnailGeometry(width: number, height: number, maxWidth: number, maxHeight: number) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height, limits.maxPageHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    pageHeight: Math.max(1, Math.round(height * scale)),
  };
}

/** How many of `pages` start within the first `firstMs` ms (all of them without a limit). */
export function leadingPages(
  pages: number,
  delays: readonly number[] | undefined,
  firstMs: number | undefined,
): number {
  if (firstMs === undefined || pages < 2) return pages;
  let start = 0;
  for (let page = 0; page < pages; page++) {
    if (page > 0 && start >= firstMs) return page;
    start += playedDelay(delays?.[page]);
  }
  return pages;
}

async function decode(input: Buffer, options: DecodeOptions): Promise<Frames> {
  const { maxWidth, maxHeight, signal } = options;
  const budget = clamp(options.budget ?? 1, Number.MIN_VALUE, 1);
  const maxStripPixels = limits.maxStripPixels * budget;
  signal?.throwIfAborted();
  const head = await sharp(input).metadata();
  signal?.throwIfAborted();
  const source = sourceSize(head);
  const { width: srcWidth, pageHeight: srcPageHeight, pages: srcPages } = source;
  if (!srcWidth || !srcPageHeight) throw new ImagingError(messages.notImage);
  if (sourceTooLarge(source)) throw new ImagingError(messages.tooManyPixels);

  const { width, pageHeight } =
    maxHeight === undefined
      ? decodeGeometry(
          srcWidth,
          srcPageHeight,
          maxWidth,
          options.upscale,
          Math.floor(limits.maxPageHeight * budget),
        )
      : thumbnailGeometry(srcWidth, srcPageHeight, maxWidth, maxHeight);
  const chunkPages = decodeChunkPages(width, pageHeight);
  const stripCap = Math.min(limits.maxFrames, Math.floor(maxStripPixels / (width * pageHeight)));
  if (stripCap < 1) throw new ImagingError(messages.tooManyPixels);
  const cap = Math.max(1, Math.min(stripCap, options.maxFrames?.(width, pageHeight) ?? stripCap));

  const total = leadingPages(srcPages, head.delay, options.firstMs);
  const groups = sampleGroups(total, cap);
  const frameBytes = width * pageHeight * 4;
  const data = Buffer.alloc(frameBytes * groups.length);
  const delay =
    total > 1
      ? groups.map((group) => group.reduce((sum, page) => sum + playedDelay(head.delay?.[page]), 0))
      : [0];

  // Output frame i is the first page of group i. Walk the source in chunks and copy those pages.
  let next = 0;
  for (let start = 0; start < total && next < groups.length; start += chunkPages) {
    signal?.throwIfAborted();
    const count = Math.min(chunkPages, total - start);
    const { data: chunk, info } = await sharp(input, {
      page: start,
      pages: count,
      limitInputPixels: limits.maxSourceSide ** 2 * chunkPages,
      // EXIF orientation only applies to a single still image
      autoOrient: srcPages === 1,
    })
      .timeout({ seconds: limits.jobTimeoutMs / 1000 })
      .resize({ width, height: pageHeight, fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    signal?.throwIfAborted();
    if (info.width !== width || info.height !== pageHeight * count || info.channels !== 4) {
      throw new Error(`unexpected decoded size ${info.width}x${info.height}x${info.channels}`);
    }
    for (; next < groups.length; next++) {
      const page = groups[next]?.[0] ?? total;
      if (page >= start + count) break;
      const offset = (page - start) * frameBytes;
      chunk.copy(data, next * frameBytes, offset, offset + frameBytes);
    }
  }

  return { data, width, pageHeight, pages: groups.length, delay, loop: head.loop ?? 0 };
}
