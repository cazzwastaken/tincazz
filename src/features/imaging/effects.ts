import sharp from 'sharp';
import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';
import { type Frames, pageOf } from './frames.js';
import { rawInput, renderPages } from './raster.js';

/** Every `/effect` (and `?effect`, each also its own prefix alias), in menu order. */
export const effectNames = [
  'deepfry',
  'jpeg',
  'haah',
  'waaw',
  'hooh',
  'woow',
  'invert',
  'greyscale',
  'pixelate',
  'blur',
  'circle',
  'spin',
  'shake',
  'reverse',
  'speed',
  'slow',
  'freeze',
  'uncaption',
] as const;

export type EffectName = (typeof effectNames)[number];

export interface EffectInfo {
  /** the slash command choice name */
  label: string;
  /** one player-facing line */
  description: string;
}

export const effectInfo: { readonly [E in EffectName]: EffectInfo } = {
  deepfry: { label: 'Deep fry', description: 'Crank the colours and fry it to a crispy JPEG.' },
  jpeg: { label: 'JPEG', description: 'Crush it through a very low quality JPEG.' },
  haah: { label: 'Haah (mirror left)', description: 'Mirror the left half onto the right.' },
  waaw: { label: 'Waaw (mirror right)', description: 'Mirror the right half onto the left.' },
  hooh: { label: 'Hooh (mirror bottom)', description: 'Mirror the bottom half onto the top.' },
  woow: { label: 'Woow (mirror top)', description: 'Mirror the top half onto the bottom.' },
  invert: { label: 'Invert', description: 'Invert the colours.' },
  greyscale: { label: 'Greyscale', description: 'Drain the colour out.' },
  pixelate: { label: 'Pixelate', description: 'Turn it into big chunky pixels.' },
  blur: { label: 'Blur', description: 'Blur it.' },
  circle: { label: 'Circle', description: 'Crop it to a circle.' },
  spin: { label: 'Spin', description: 'Make it spin.' },
  shake: { label: 'Shake', description: 'Make it shake.' },
  reverse: { label: 'Reverse', description: 'Play a GIF backwards.' },
  speed: { label: 'Speed up', description: 'Play a GIF twice as fast.' },
  slow: { label: 'Slow down', description: 'Play a GIF at half speed.' },
  freeze: { label: 'Freeze', description: 'Play a GIF once, then stop.' },
  uncaption: { label: 'Uncaption', description: 'Cut the white caption bar off the top.' },
};

export function isEffectName(value: string): value is EffectName {
  return (effectNames as readonly string[]).includes(value);
}

/** Effects that only change an animation's timing: a still image is refused. */
const timingEffects: ReadonlySet<EffectName> = new Set(['reverse', 'speed', 'slow', 'freeze']);

export function effectNeedsAnimation(effect: EffectName): boolean {
  return timingEffects.has(effect);
}

/**
 * Whether the decoder should enlarge a small source to the usual working width. Effects that only
 * retime or crop keep the source's own size, like a plain conversion.
 */
export function effectUpscales(effect: EffectName): boolean {
  return !timingEffects.has(effect) && effect !== 'uncaption';
}

/** The fastest delay GIF players honour; shorter ones are played at 100 ms. */
const minDelayMs = 20;
/** `slow` never stretches a frame past this (unless it already was longer). */
const maxSlowDelayMs = 1000;

/** A still image becomes this many frames of `delay` ms for the moving effects. */
const motion = {
  spin: { frames: 20, delay: 60, msPerTurn: 1200 },
  shake: { frames: 12, delay: 40 },
} as const;

/**
 * Applies `effect` to every frame. The timing effects need an animated source and throw
 * `messages.notAnimated` for a still one; `uncaption` throws `messages.noCaptionBar` when there is
 * no caption bar. `signal` is checked between pages.
 */
export async function applyEffect(
  frames: Frames,
  effect: EffectName,
  signal?: AbortSignal,
): Promise<Frames> {
  if (timingEffects.has(effect) && frames.pages < 2) throw new ImagingError(messages.notAnimated);
  switch (effect) {
    case 'deepfry':
      return mapPages(frames, signal, deepfryPage);
    case 'jpeg':
      return mapPages(frames, signal, jpegPage);
    case 'haah':
    case 'waaw':
      return mirrorColumns(frames, effect === 'haah');
    case 'hooh':
    case 'woow':
      return mirrorRows(frames, effect === 'woow');
    case 'invert':
      return mapBytes(frames, (src, dst, i) => {
        dst[i] = 255 - (src[i] ?? 0);
        dst[i + 1] = 255 - (src[i + 1] ?? 0);
        dst[i + 2] = 255 - (src[i + 2] ?? 0);
      });
    case 'greyscale':
      return mapBytes(frames, (src, dst, i) => {
        const y = Math.round(
          0.299 * (src[i] ?? 0) + 0.587 * (src[i + 1] ?? 0) + 0.114 * (src[i + 2] ?? 0),
        );
        dst[i] = y;
        dst[i + 1] = y;
        dst[i + 2] = y;
      });
    case 'pixelate':
      return pixelate(frames);
    case 'blur':
      return mapPages(frames, signal, (page, width, height) =>
        sharp(page, rawInput(width, height))
          .blur(Math.max(2, width / 80))
          .raw()
          .toBuffer(),
      );
    case 'circle':
      return circle(frames);
    case 'spin':
      return spin(frames, signal);
    case 'shake':
      return shake(frames, signal);
    case 'reverse':
      return reverse(frames);
    case 'speed':
      return speed(frames);
    case 'slow':
      return {
        ...frames,
        delay: frames.delay.map((d) => Math.max(d, Math.min(maxSlowDelayMs, d * 2))),
      };
    case 'freeze':
      // Loop count 1 writes no loop extension: players show the animation once.
      return { ...frames, delay: [...frames.delay], loop: 1 };
    case 'uncaption':
      return uncaption(frames);
  }
}

const frameBytes = (frames: Pick<Frames, 'width' | 'pageHeight'>) =>
  frames.width * frames.pageHeight * 4;

/** Runs `run` on each page (same size in and out), keeping timing. */
async function mapPages(
  frames: Frames,
  signal: AbortSignal | undefined,
  run: (page: Buffer, width: number, height: number) => Promise<Buffer>,
): Promise<Frames> {
  const data = await renderPages(frames, frames.pages, signal, (index) =>
    run(pageOf(frames, index), frames.width, frames.pageHeight),
  );
  return { ...frames, data, delay: [...frames.delay] };
}

/** Puts a page's own alpha back on the RGB of a JPEG round trip. */
async function jpegRoundTrip(page: Buffer, jpeg: Buffer, width: number, height: number) {
  const rgb = await sharp(jpeg).removeAlpha().raw().toBuffer();
  if (rgb.length !== width * height * 3) throw new Error('unexpected JPEG size');
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < out.length; i += 4, j += 3) {
    out[i] = rgb[j] ?? 0;
    out[i + 1] = rgb[j + 1] ?? 0;
    out[i + 2] = rgb[j + 2] ?? 0;
    out[i + 3] = page[i + 3] ?? 0;
  }
  return out;
}

async function deepfryPage(page: Buffer, width: number, height: number): Promise<Buffer> {
  const jpeg = await sharp(page, rawInput(width, height))
    .removeAlpha()
    .modulate({ saturation: 3, brightness: 1.1 })
    .linear(1.7, -70)
    // A 3x3 sharpening kernel: `sharpen()` works in LAB and costs ten times as much per frame.
    .convolve({ width: 3, height: 3, kernel: [0, -1, 0, -1, 5, -1, 0, -1, 0] })
    .jpeg({ quality: 10 })
    .toBuffer();
  return jpegRoundTrip(page, jpeg, width, height);
}

async function jpegPage(page: Buffer, width: number, height: number): Promise<Buffer> {
  const jpeg = await sharp(page, rawInput(width, height))
    .removeAlpha()
    .jpeg({ quality: 4 })
    .toBuffer();
  return jpegRoundTrip(page, jpeg, width, height);
}

/** Per-pixel colour change; alpha is kept. */
function mapBytes(frames: Frames, map: (src: Buffer, dst: Buffer, i: number) => void): Frames {
  const data = Buffer.alloc(frames.data.length);
  const src = frames.data;
  // Writes the channels in place: no per-pixel allocation on strips of up to tens of millions.
  for (let i = 0; i < src.length; i += 4) {
    map(src, data, i);
    data[i + 3] = src[i + 3] ?? 0;
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/** haah (`keepLeft`): the left half mirrored onto the right; waaw: the right half onto the left. */
function mirrorColumns(frames: Frames, keepLeft: boolean): Frames {
  // A fresh allocation starts at offset 0 of its own memory, so it can be read as whole pixels.
  const data = Buffer.alloc(frames.data.length);
  frames.data.copy(data);
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  const { width } = frames;
  const rows = frames.pageHeight * frames.pages;
  const half = Math.floor(width / 2);
  for (let y = 0; y < rows; y++) {
    const row = y * width;
    for (let x = 0; x < half; x++) {
      const left = row + x;
      const right = row + width - 1 - x;
      if (keepLeft) pixels[right] = pixels[left] ?? 0;
      else pixels[left] = pixels[right] ?? 0;
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/** woow (`keepTop`): the top half mirrored onto the bottom; hooh: the bottom half onto the top. */
function mirrorRows(frames: Frames, keepTop: boolean): Frames {
  const data = Buffer.from(frames.data);
  const rowBytes = frames.width * 4;
  const h = frames.pageHeight;
  for (let page = 0; page < frames.pages; page++) {
    const base = page * frameBytes(frames);
    for (let y = 0; y < Math.floor(h / 2); y++) {
      const top = base + y * rowBytes;
      const bottom = base + (h - 1 - y) * rowBytes;
      if (keepTop) data.copy(data, bottom, top, top + rowBytes);
      else data.copy(data, top, bottom, bottom + rowBytes);
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/** Blocks of about a 32nd of the width (at least 2 px), each filled with its average colour. */
function pixelate(frames: Frames): Frames {
  const { width, pageHeight } = frames;
  const block = Math.max(2, Math.round(width / 32));
  const data = Buffer.alloc(frames.data.length);
  const src = frames.data;
  for (let page = 0; page < frames.pages; page++) {
    const base = page * frameBytes(frames);
    for (let by = 0; by < pageHeight; by += block) {
      const yEnd = Math.min(pageHeight, by + block);
      for (let bx = 0; bx < width; bx += block) {
        const xEnd = Math.min(width, bx + block);
        const sum = [0, 0, 0, 0];
        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const i = base + (y * width + x) * 4;
            for (let c = 0; c < 4; c++) sum[c] = (sum[c] ?? 0) + (src[i + c] ?? 0);
          }
        }
        const n = (yEnd - by) * (xEnd - bx);
        const avg = sum.map((s) => Math.round(s / n));
        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const i = base + (y * width + x) * 4;
            for (let c = 0; c < 4; c++) data[i + c] = avg[c] ?? 0;
          }
        }
      }
    }
  }
  return { ...frames, data, delay: [...frames.delay] };
}

/** The centred square of each frame inside a circle; outside it is transparent. */
function circle(frames: Frames): Frames {
  const side = Math.min(frames.width, frames.pageHeight);
  const left = Math.floor((frames.width - side) / 2);
  const top = Math.floor((frames.pageHeight - side) / 2);
  const radius = side / 2;
  const mask = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const d = Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
      mask[y * side + x] = Math.round(Math.min(1, Math.max(0, radius - d)) * 255);
    }
  }
  const out = { width: side, pageHeight: side };
  const data = Buffer.alloc(frameBytes(out) * frames.pages);
  for (let page = 0; page < frames.pages; page++) {
    const srcBase = page * frameBytes(frames);
    const dstBase = page * frameBytes(out);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const m = mask[y * side + x] ?? 0;
        if (m === 0) continue;
        const s = srcBase + ((y + top) * frames.width + x + left) * 4;
        const d = dstBase + (y * side + x) * 4;
        frames.data.copy(data, d, s, s + 3);
        data[d + 3] = Math.round(((frames.data[s + 3] ?? 0) * m) / 255);
      }
    }
  }
  return { ...frames, ...out, data, delay: [...frames.delay] };
}

/**
 * Output frames of a moving effect: a still image becomes `still.frames` frames of `still.delay`
 * ms; an animation of fewer than that many frames is repeated until it has at least as many (as
 * far as the frame and pixel limits allow), so the motion stays smooth. Returns the source page
 * and delay of each output frame.
 */
export function motionFrames(
  frames: Pick<Frames, 'width' | 'pageHeight' | 'pages' | 'delay'>,
  still: { frames: number; delay: number },
): { source: number[]; delay: number[] } {
  if (frames.pages === 1) {
    return {
      source: Array.from({ length: still.frames }, () => 0),
      delay: Array.from({ length: still.frames }, () => still.delay),
    };
  }
  const cap = Math.min(
    limits.maxFrames,
    Math.floor(limits.maxStripPixels / (frames.width * frames.pageHeight)),
  );
  const repeats = Math.max(
    1,
    Math.min(Math.ceil(still.frames / frames.pages), Math.floor(cap / frames.pages)),
  );
  const source: number[] = [];
  for (let r = 0; r < repeats; r++) for (let p = 0; p < frames.pages; p++) source.push(p);
  return { source, delay: source.map((p) => frames.delay[p] ?? 0) };
}

const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

/**
 * The loop count of a moving effect's output: a still source (whose GIF may say "play once") now
 * moves, so it loops forever; an animation keeps its own count.
 */
export function motionLoop(frames: Pick<Frames, 'pages' | 'loop'>): number {
  return frames.pages === 1 ? 0 : frames.loop;
}

/** Rotates about the centre in whole turns over the loop (about one per 1.2 s), canvas kept. */
async function spin(frames: Frames, signal: AbortSignal | undefined): Promise<Frames> {
  const { source, delay } = motionFrames(frames, motion.spin);
  const total = delay.reduce((sum, d) => sum + d, 0);
  const turns = Math.max(1, Math.round(total / motion.spin.msPerTurn));
  const { width, pageHeight } = frames;
  const data = await renderPages(frames, source.length, signal, async (index) => {
    const angle = ((360 * turns * index) / source.length) % 360;
    const page = pageOf(frames, source[index] ?? 0);
    if (angle === 0) return Buffer.from(page);
    const { data: rotated, info } = await sharp(page, rawInput(width, pageHeight))
      .rotate(angle, { background: transparent })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return cropCentre({ data: rotated, width: info.width, height: info.height }, width, pageHeight);
  });
  return { ...frames, data, pages: source.length, delay, loop: motionLoop(frames) };
}

/**
 * `raster` centred in a transparent `width` x `height` canvas: cropped on an axis where it is
 * larger, padded where it is smaller (a wide image turned 90° is narrower than its canvas).
 */
export function cropCentre(
  raster: { data: Buffer; width: number; height: number },
  width: number,
  height: number,
): Buffer {
  const left = Math.max(0, Math.floor((raster.width - width) / 2));
  const top = Math.max(0, Math.floor((raster.height - height) / 2));
  const padX = Math.max(0, Math.floor((width - raster.width) / 2));
  const padY = Math.max(0, Math.floor((height - raster.height) / 2));
  const out = Buffer.alloc(width * height * 4);
  const copyWidth = Math.min(width, raster.width - left);
  const rows = Math.min(height, raster.height - top);
  for (let y = 0; y < rows; y++) {
    const s = ((y + top) * raster.width + left) * 4;
    raster.data.copy(out, ((y + padY) * width + padX) * 4, s, s + copyWidth * 4);
  }
  return out;
}

/** A small seeded generator (mulberry32), so a shake is the same every time. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Shifts each frame by a small pseudo-random offset; the uncovered edge is transparent. */
async function shake(frames: Frames, signal: AbortSignal | undefined): Promise<Frames> {
  const { source, delay } = motionFrames(frames, motion.shake);
  const { width, pageHeight } = frames;
  const amplitude = Math.max(2, Math.round(Math.min(width, pageHeight) * 0.04));
  const random = seededRandom(0x5eed);
  const offsets = source.map(() => ({
    dx: Math.round((random() * 2 - 1) * amplitude),
    dy: Math.round((random() * 2 - 1) * amplitude),
  }));
  const rowBytes = width * 4;
  const data = await renderPages(frames, source.length, signal, async (index) => {
    const page = pageOf(frames, source[index] ?? 0);
    const { dx = 0, dy = 0 } = offsets[index] ?? {};
    const out = Buffer.alloc(rowBytes * pageHeight);
    const x0 = Math.max(0, dx);
    const x1 = Math.min(width, width + dx);
    for (let y = 0; y < pageHeight; y++) {
      const sy = y - dy;
      if (sy < 0 || sy >= pageHeight || x1 <= x0) continue;
      page.copy(
        out,
        y * rowBytes + x0 * 4,
        sy * rowBytes + (x0 - dx) * 4,
        sy * rowBytes + (x1 - dx) * 4,
      );
    }
    return out;
  });
  return { ...frames, data, pages: source.length, delay, loop: motionLoop(frames) };
}

function reverse(frames: Frames): Frames {
  const bytes = frameBytes(frames);
  const data = Buffer.alloc(frames.data.length);
  for (let page = 0; page < frames.pages; page++) {
    const from = frames.pages - 1 - page;
    frames.data.copy(data, page * bytes, from * bytes, (from + 1) * bytes);
  }
  return { ...frames, data, delay: [...frames.delay].reverse() };
}

/**
 * Halves each delay in whole centiseconds (GIF's unit), never below `minDelayMs`. When every frame
 * is already that fast, every other frame is dropped instead (an animation of 2 frames is kept).
 */
function speed(frames: Frames): Frames {
  if (frames.delay.every((d) => d <= minDelayMs)) {
    if (frames.pages <= 2) return { ...frames, delay: [...frames.delay] };
    const bytes = frameBytes(frames);
    const pages = Math.ceil(frames.pages / 2);
    const data = Buffer.alloc(bytes * pages);
    const delay: number[] = [];
    for (let page = 0; page < pages; page++) {
      frames.data.copy(data, page * bytes, page * 2 * bytes, (page * 2 + 1) * bytes);
      delay.push(frames.delay[page * 2] ?? minDelayMs);
    }
    return { ...frames, data, pages, delay };
  }
  return {
    ...frames,
    delay: frames.delay.map((d) => Math.max(minDelayMs, Math.round(d / 20) * 10)),
  };
}

/** A pixel that reads as caption-bar white: light in every channel and mostly opaque. */
function nearWhite(data: Buffer, i: number): boolean {
  return (
    (data[i + 3] ?? 0) >= 200 &&
    (data[i] ?? 0) >= 225 &&
    (data[i + 1] ?? 0) >= 225 &&
    (data[i + 2] ?? 0) >= 225
  );
}

/**
 * Finds a caption bar on the first frame: it starts with a fully white row at the very top, and
 * every row in it is white at both edges and at least a fifth white (the caption's text sits in
 * the middle, and a bold line of it can cover most of a row).
 * The bar ends at its last fully white row (the padding under the text). Returns the rows to cut,
 * or 0 when there is no bar of at least 5% of the height that leaves a fifth of the image below.
 */
export function captionBarHeight(frames: Frames): number {
  const { width, pageHeight, data } = frames;
  const margin = Math.max(2, Math.round(width / 50));
  const slack = Math.max(1, Math.floor(width / 200));
  const whiteIn = (y: number, from: number, to: number) => {
    let count = 0;
    for (let x = from; x < to; x++) if (nearWhite(data, (y * width + x) * 4)) count++;
    return count;
  };
  const fullyWhite = (y: number) => whiteIn(y, 0, width) >= width - slack;
  const barLike = (y: number) =>
    whiteIn(y, 0, margin) === margin &&
    whiteIn(y, width - margin, width) === margin &&
    whiteIn(y, 0, width) >= width / 5;

  if (!fullyWhite(0)) return 0;
  let lastWhite = 0;
  for (let y = 0; y < pageHeight && barLike(y); y++) {
    if (fullyWhite(y)) lastWhite = y;
  }
  const cut = lastWhite + 1;
  if (cut < pageHeight * 0.05 || pageHeight - cut < Math.max(16, pageHeight * 0.2)) return 0;
  return cut;
}

function uncaption(frames: Frames): Frames {
  const cut = captionBarHeight(frames);
  if (cut === 0) throw new ImagingError(messages.noCaptionBar);
  const pageHeight = frames.pageHeight - cut;
  const rowBytes = frames.width * 4;
  const bytes = rowBytes * pageHeight;
  const data = Buffer.alloc(bytes * frames.pages);
  for (let page = 0; page < frames.pages; page++) {
    const start = page * frameBytes(frames) + cut * rowBytes;
    frames.data.copy(data, page * bytes, start, start + bytes);
  }
  return { ...frames, data, pageHeight, delay: [...frames.delay] };
}
