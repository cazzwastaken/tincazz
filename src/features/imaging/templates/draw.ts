import sharp from 'sharp';
import { limits } from '../config.js';
import type { DecodeOptions } from '../decode.js';
import { captionFontFile, ensureFonts } from '../fonts.js';
import { type Frames, pageOf, sampleGroups } from '../frames.js';
import { blendOver, type Raster, rawInput } from '../raster.js';

/**
 * SVG font families of the bundled faces. SVG text (librsvg) finds them through fontconfig once
 * they are registered, see {@link ensureTemplateFonts}. Only fixed labels are drawn as SVG text;
 * user text goes through Pango (`renderTextRaster`) for wrapping and the emoji fallback.
 * Production has only the bundled faces, so ask only for those: display at weight 900 (Black),
 * serif italic, script regular, sans at 400 or 600 (SemiBold).
 */
export const svgFonts = {
  display: "'Barlow Condensed', 'Noto Sans'",
  serif: "'DM Serif Display', 'Noto Sans'",
  script: "'Great Vibes', 'Noto Sans'",
  sans: "'Noto Sans'",
} as const;

let registered: Promise<void> | undefined;

/**
 * Registers every bundled face with fontconfig, Barlow Condensed included (captions pass its file
 * on each render, so `ensureFonts` leaves it out), so SVG text can name them.
 */
export function ensureTemplateFonts(): Promise<void> {
  registered ??= (async () => {
    await ensureFonts();
    await sharp({
      text: {
        text: 'A',
        font: 'Barlow Condensed Black 10',
        fontfile: captionFontFile,
        rgba: true,
        dpi: 72,
      },
    })
      .png()
      .toBuffer();
  })();
  return registered;
}

/** A stable 32-bit hash (FNV-1a) of a string, for seeds and stable "random" picks. */
export function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A small seeded generator (mulberry32), so a template draws the same every time. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** Text safe inside SVG markup. */
export function escapeXml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? char,
  );
}

/** An SVG document rendered to a straight-alpha RGBA raster. */
export async function svgRaster(svg: string): Promise<Raster> {
  const { data, info } = await sharp(Buffer.from(svg))
    .timeout({ seconds: limits.jobTimeoutMs / 1000 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** An SVG document of `width` x `height` around `body`. */
export function svgDoc(width: number, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
}

/** The box of a raster's pixels with any alpha, or null when it is empty. */
export function alphaBounds(raster: Raster) {
  let left = raster.width;
  let top = raster.height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < raster.height; y++) {
    for (let x = 0; x < raster.width; x++) {
      if ((raster.data[(y * raster.width + x) * 4 + 3] ?? 0) === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return null;
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** A raster cropped to `box`. */
export function cropRaster(
  raster: Raster,
  box: { left: number; top: number; width: number; height: number },
): Raster {
  const data = Buffer.alloc(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    const s = ((box.top + y) * raster.width + box.left) * 4;
    raster.data.copy(data, y * box.width * 4, s, s + box.width * 4);
  }
  return { data, width: box.width, height: box.height };
}

/** A raster resized to exactly `width` x `height`. */
export async function resizeRaster(raster: Raster, width: number, height: number): Promise<Raster> {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w === raster.width && h === raster.height) return raster;
  const data = await sharp(raster.data, rawInput(raster.width, raster.height))
    .resize(w, h, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer();
  return { data, width: w, height: h };
}

export interface LabelStyle {
  family: string;
  weight?: number;
  italic?: boolean;
  fill: string;
  stroke?: string;
  /** stroke width as a share of the font size */
  strokeEm?: number;
  /** letter spacing as a share of the font size */
  spacingEm?: number;
  /** horizontal skew in degrees (negative leans right) */
  skew?: number;
}

/**
 * A fixed label (never user text) drawn as SVG text and trimmed to its ink. `stretch` fills the
 * box exactly like wood type; `fit` keeps the aspect ratio inside it.
 */
export async function label(
  text: string,
  style: LabelStyle,
  box: { width: number; height: number },
  mode: 'fit' | 'stretch' = 'fit',
): Promise<Raster> {
  await ensureTemplateFonts();
  const size = clamp(Math.round(box.height * 1.6), 12, 240);
  const pad = Math.ceil(size * 0.5);
  const width = Math.ceil(size * (0.75 + (style.spacingEm ?? 0)) * [...text].length) + 2 * pad;
  const height = Math.ceil(size * 1.6) + 2 * pad;
  const stroke = style.stroke
    ? ` stroke="${style.stroke}" stroke-width="${((style.strokeEm ?? 0.08) * size).toFixed(2)}" stroke-linejoin="round" paint-order="stroke"`
    : '';
  const svg = svgDoc(
    width,
    height,
    `<g transform="skewX(${style.skew ?? 0})"><text x="${pad + (style.skew ? size * 0.6 : 0)}" y="${pad + size * 1.1}" font-family="${style.family}" font-size="${size}" font-weight="${style.weight ?? 400}" font-style="${style.italic ? 'italic' : 'normal'}" letter-spacing="${((style.spacingEm ?? 0) * size).toFixed(2)}" fill="${style.fill}"${stroke}>${escapeXml(text)}</text></g>`,
  );
  const raster = await svgRaster(svg);
  const bounds = alphaBounds(raster);
  if (!bounds) return { data: Buffer.alloc(4), width: 1, height: 1 };
  const ink = cropRaster(raster, bounds);
  if (mode === 'stretch') return resizeRaster(ink, box.width, box.height);
  const scale = Math.min(box.width / ink.width, box.height / ink.height);
  return resizeRaster(ink, ink.width * scale, ink.height * scale);
}

/**
 * Smooth value noise in [0, 1]: random values on a grid of `cell` px, eased between. Seeded, so
 * a texture is the same every render (and on every frame).
 */
export function valueNoise(
  width: number,
  height: number,
  cell: number,
  seed: number,
): Float32Array {
  const random = seeded(seed);
  const cols = Math.ceil(width / cell) + 2;
  const rows = Math.ceil(height / cell) + 2;
  const grid = new Float32Array(cols * rows);
  for (let i = 0; i < grid.length; i++) grid[i] = random();
  const out = new Float32Array(width * height);
  const ease = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < height; y++) {
    const gy = y / cell;
    const y0 = Math.floor(gy);
    const ty = ease(gy - y0);
    for (let x = 0; x < width; x++) {
      const gx = x / cell;
      const x0 = Math.floor(gx);
      const tx = ease(gx - x0);
      const a = grid[y0 * cols + x0] ?? 0;
      const b = grid[y0 * cols + x0 + 1] ?? 0;
      const c = grid[(y0 + 1) * cols + x0] ?? 0;
      const d = grid[(y0 + 1) * cols + x0 + 1] ?? 0;
      out[y * width + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}

/** Several octaves of {@link valueNoise}, from `cell` px down by halves, normalised to [0, 1]. */
export function fractalNoise(
  width: number,
  height: number,
  cell: number,
  octaves: number,
  seed: number,
): Float32Array {
  const out = new Float32Array(width * height);
  let amplitude = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const layer = valueNoise(width, height, Math.max(1, cell / 2 ** o), seed + o * 7919);
    for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) + (layer[i] ?? 0) * amplitude;
    total += amplitude;
    amplitude /= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) / total;
  return out;
}

/** Page `index` of `frames` resized to cover `width` x `height` (centred crop), as raw RGBA. */
export async function coverPage(
  frames: Frames,
  index: number,
  width: number,
  height: number,
): Promise<Buffer> {
  if (frames.width === width && frames.pageHeight === height)
    return Buffer.from(pageOf(frames, index));
  return sharp(pageOf(frames, index), rawInput(frames.width, frames.pageHeight))
    .resize(width, height, { fit: 'cover', position: 'centre' })
    .ensureAlpha()
    .raw()
    .toBuffer();
}

/**
 * The box for a photo `width` wide: its height follows the source's aspect ratio, clamped to
 * `minRatio`..`maxRatio` (height / width), so a template keeps its shape for any source.
 */
export function photoBox(
  frames: Pick<Frames, 'width' | 'pageHeight'>,
  width: number,
  minRatio: number,
  maxRatio: number,
): { width: number; height: number } {
  const ratio = clamp(frames.pageHeight / Math.max(1, frames.width), minRatio, maxRatio);
  return { width, height: Math.max(1, Math.round(width * ratio)) };
}

/** Fills transparent and translucent pixels of a raw RGBA page over a solid colour, in place. */
export function backWith(page: Buffer, rgb: readonly [number, number, number]): void {
  for (let i = 0; i < page.length; i += 4) {
    const a = page[i + 3] ?? 0;
    if (a === 255) continue;
    const t = a / 255;
    page[i] = Math.round((page[i] ?? 0) * t + rgb[0] * (1 - t));
    page[i + 1] = Math.round((page[i + 1] ?? 0) * t + rgb[1] * (1 - t));
    page[i + 2] = Math.round((page[i + 2] ?? 0) * t + rgb[2] * (1 - t));
    page[i + 3] = 255;
  }
}

/**
 * Stretches a raw RGBA page's colours around mid grey by `amount` (1 keeps them) and scales them
 * by `gain`, in place.
 */
export function contrast(page: Buffer, amount: number, gain = 1): void {
  for (let i = 0; i < page.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = page[i + c] ?? 0;
      page[i + c] = clamp(Math.round(((v - 128) * amount + 128) * gain), 0, 255);
    }
  }
}

/** Mixes a raw RGBA page towards its own greyscale (`amount` 1) or sepia (`sepia` 1), in place. */
export function tone(page: Buffer, amount: number, sepia = 0): void {
  for (let i = 0; i < page.length; i += 4) {
    const r = page[i] ?? 0;
    const g = page[i + 1] ?? 0;
    const b = page[i + 2] ?? 0;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const tr = y + sepia * (y * 0.18 + 12);
    const tg = y + sepia * (y * 0.02);
    const tb = y - sepia * (y * 0.2);
    page[i] = clamp(Math.round(r + (tr - r) * amount), 0, 255);
    page[i + 1] = clamp(Math.round(g + (tg - g) * amount), 0, 255);
    page[i + 2] = clamp(Math.round(b + (tb - b) * amount), 0, 255);
  }
}

/**
 * Output frames at a fixed tick: a still source gets `stillFrames` ticks of `tick` ms; an
 * animation plays through once (looping if it is shorter than `stillFrames` ticks), sampled at
 * `tick` or slower so it stays within `maxFrames` (at most `limits.maxFrames`). With `maxTick`,
 * the tick never grows past it: a long animation then plays only its first `maxFrames` ticks,
 * smoothly, instead of all of it at a few frames a second. Returns each frame's source page and
 * delay.
 */
export function tickTimeline(
  delays: readonly number[],
  tick: number,
  stillFrames: number,
  maxFrames: number = limits.maxFrames,
  maxTick = Number.POSITIVE_INFINITY,
): { source: number[]; delay: number[] } {
  if (delays.length < 2) {
    return {
      source: Array.from({ length: stillFrames }, () => 0),
      delay: Array.from({ length: stillFrames }, () => tick),
    };
  }
  const total = delays.reduce((sum, d) => sum + d, 0);
  const cap = Math.min(maxFrames, limits.maxFrames);
  const step = Math.min(Math.max(tick, Math.ceil(total / cap / 10) * 10), Math.max(tick, maxTick));
  const count = clamp(Math.max(stillFrames, Math.round(total / step)), 1, cap);
  const source: number[] = [];
  for (let j = 0; j < count; j++) {
    const t = total > 0 ? (j * step) % total : 0;
    let page = 0;
    let end = delays[0] ?? 0;
    while (t >= end && page < delays.length - 1) {
      page++;
      end += delays[page] ?? 0;
    }
    source.push(page);
  }
  return { source, delay: source.map(() => step) };
}

/**
 * Builds a template's frames: `template` (the drawn page, shared) is copied under (or over, with
 * `photoOnTop` false) each source page placed by `place`. Used by every template that frames a
 * photo, so a still source makes one page and an animation keeps its frames and delays.
 */
export async function framePhoto(
  frames: Frames,
  canvas: { width: number; height: number },
  options: {
    background: Buffer;
    overlay?: Raster;
    box: { left: number; top: number; width: number; height: number };
    /** prepares one cover-cropped page in place (tone, backing...) */
    prepare?: (page: Buffer, index: number) => void;
    /** draws the photo into the canvas page itself (masks, distortion); default a straight copy */
    draw?: (canvasPage: Buffer, photo: Buffer, index: number) => void;
    signal?: AbortSignal;
  },
): Promise<Frames> {
  const { background, overlay, box, prepare, draw, signal } = options;
  const bytes = canvas.width * canvas.height * 4;
  const data = Buffer.alloc(bytes * frames.pages);
  for (let index = 0; index < frames.pages; index++) {
    if (index % 4 === 0) {
      // Let other work (the gateway heartbeat, other commands) run between batches of frames.
      if (index > 0) await yieldToLoop();
      signal?.throwIfAborted();
    }
    const photo = await coverPage(frames, index, box.width, box.height);
    prepare?.(photo, index);
    const page = data.subarray(index * bytes, (index + 1) * bytes);
    background.copy(page);
    if (draw) draw(page, photo, index);
    else
      blendOver(
        page,
        canvas,
        { data: photo, width: box.width, height: box.height },
        box.left,
        box.top,
      );
    if (overlay) blendOver(page, canvas, overlay, 0, 0);
  }
  signal?.throwIfAborted();
  return {
    data,
    width: canvas.width,
    pageHeight: canvas.height,
    pages: frames.pages,
    delay: [...frames.delay],
    loop: frames.loop,
  };
}

/** Resolves on the next turn of the event loop, after pending I/O callbacks. */
export function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Decode options for a photo `boxWidth` wide on a rung `maxWidth` wide: twice the box's width,
 * capped at the rung, so a wide source still has the rows to fill a box of a clamped shape and
 * `coverPage` scales down instead of up. `canvasPixels` gives the output page's pixels (or a
 * lower bound) for a decoded page size, so the decode keeps only the frames `frameCap` allows.
 */
export function photoDecode(
  boxWidth: number,
  maxWidth: number,
  signal: AbortSignal | undefined,
  canvasPixels: (width: number, pageHeight: number) => number,
): DecodeOptions {
  return {
    maxWidth: Math.min(maxWidth, 2 * boxWidth),
    upscale: true,
    maxFrames: (width, pageHeight) => frameCap(canvasPixels(width, pageHeight)),
    signal,
  };
}

/**
 * Output pixels (width x height x frames) an animated template stays within. Encoding busy GIF
 * frames runs at about a million pixels a second on a quiet core and several times slower on a
 * busy host, so this keeps the worst case (100 frames of a noisy source) to a few seconds and
 * inside `limits.jobTimeoutMs` even when the machine is loaded. Below the existing image commands'
 * worst case (`/meme` on 100 frames at 320 px is about 10M).
 */
export const encodePixelBudget = 5_000_000;

/** How many frames of a `canvasPixels` page fit {@link encodePixelBudget} (at least 1). */
export function frameCap(canvasPixels: number): number {
  return clamp(Math.floor(encodePixelBudget / Math.max(1, canvasPixels)), 1, limits.maxFrames);
}

/**
 * At most `cap` frames: an animation with more is sampled evenly (`sampleGroups`), each kept
 * frame taking the delays of the frames it stands for, so it plays as long as before.
 */
export function capFrames(frames: Frames, cap: number): Frames {
  if (frames.pages <= cap) return frames;
  const groups = sampleGroups(frames.pages, cap);
  const bytes = frames.width * frames.pageHeight * 4;
  const data = Buffer.alloc(bytes * groups.length);
  const delay: number[] = [];
  groups.forEach((group, index) => {
    pageOf(frames, group[0] ?? 0).copy(data, index * bytes);
    delay.push(group.reduce((sum, page) => sum + (frames.delay[page] ?? 0), 0));
  });
  return { ...frames, data, pages: groups.length, delay };
}
