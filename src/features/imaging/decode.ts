import sharp, { type Metadata } from 'sharp';
import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';
import { type Frames, keptPage, sampleGroups } from './frames.js';

/**
 * Most decoded bytes per sharp call. A call replays the animation up to its first page, so smaller
 * chunks make long animations slower and larger ones take more memory.
 */
const maxChunkBytes = 48 * 1024 * 1024;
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
   * Most frames the op can use from `pages` source pages of the decoded size (the frames its output
   * can encode, see `FrameBudget`), so the strip keeps only those, sampled once (`sampleGroups`,
   * each group showing its `keptPage`) with the strip cap: it trims the frames kept, not the pages
   * read, which every page still is. Asked before any pixel is decoded, and only for an animation.
   */
  maxFrames?: (width: number, pageHeight: number, pages: number) => number | Promise<number>;
  /**
   * Sample as an animation that stops, whatever its loop count, so the last frame kept is its last
   * page (for an op that makes it stop).
   */
  stops?: boolean;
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
    // the caller's own error first: an op aborted mid-probe throws the signal's reason, not a wrapper
    if (error instanceof CallerError) throw error.cause;
    if (options.signal?.aborted) throw error;
    if (error instanceof ImagingError) throw error;
    throw new ImagingError(messages.notImage);
  }
}

/**
 * An error thrown by the caller's `maxFrames` (a frame-wise op's probe runs the op): it is passed
 * on as it was thrown, so a bug in an op is not reported as a broken image.
 */
class CallerError extends Error {
  constructor(cause: unknown) {
    super('maxFrames failed', { cause });
  }
}

async function askMaxFrames(
  maxFrames: NonNullable<DecodeOptions['maxFrames']>,
  width: number,
  pageHeight: number,
  pages: number,
): Promise<number> {
  try {
    return await maxFrames(width, pageHeight, pages);
  } catch (error) {
    throw new CallerError(error);
  }
}

/**
 * Source size from the header probe: a single page is measured after EXIF orientation. The pages of
 * an AVIF are separate pictures, not frames, so only its first is used.
 */
function sourceSize(head: Metadata) {
  const pages = head.format === 'heif' ? 1 : (head.pages ?? 1);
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

/** Pages per decode call: as many RGBA pages of the working size as fit `maxChunkBytes`, at least one. */
export function decodeChunkPages(width: number, pageHeight: number): number {
  return Math.max(1, Math.floor(maxChunkBytes / (width * pageHeight * 4)));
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
  const total = leadingPages(srcPages, head.delay, options.firstMs);
  const wanted =
    total > 1 && options.maxFrames
      ? await askMaxFrames(options.maxFrames, width, pageHeight, total)
      : stripCap;
  signal?.throwIfAborted();
  const cap = Math.max(1, Math.min(stripCap, wanted));

  const groups = sampleGroups(total, cap);
  const loop = head.loop ?? 0;
  // The page each output frame shows: its group's first, or an animation that stops ends on its last.
  const sampled = { pages: total, loop: options.stops ? 1 : loop };
  const kept = groups.map((group) => keptPage(sampled, group[0] ?? 0, group.length));
  const frameBytes = width * pageHeight * 4;
  const data = Buffer.alloc(frameBytes * groups.length);
  const delay =
    total > 1
      ? groups.map((group) => group.reduce((sum, page) => sum + playedDelay(head.delay?.[page]), 0))
      : [0];

  // Walk the source in chunks and copy the kept pages.
  let next = 0;
  for (let start = 0; start < total && next < kept.length; start += chunkPages) {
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
    for (; next < kept.length; next++) {
      const page = kept[next] ?? total;
      if (page >= start + count) break;
      const offset = (page - start) * frameBytes;
      chunk.copy(data, next * frameBytes, offset, offset + frameBytes);
    }
  }

  return { data, width, pageHeight, pages: groups.length, delay, loop };
}
