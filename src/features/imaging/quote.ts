import sharp from 'sharp';
import { limits } from './config.js';
import { encodeGif, type GifTuning, timeLeft } from './encode.js';
import { ImagingError, messages } from './errors.js';
import { downloadImage, type Fetcher } from './fetch.js';
import { ensureFonts, messageFont, quoteFont, signatureFont } from './fonts.js';
import { type Frames, halveFrames } from './frames.js';
import { cleanName, type MessageSnapshot } from './message.js';
import {
  defaultQuoteTheme,
  hexRgb,
  type QuoteTheme,
  type QuoteThemeName,
  quoteThemes,
} from './quote-themes.js';
import type { Raster } from './raster.js';
import { cleanMessageText, escapeMarkup, type MentionNames, runsText } from './text.js';
import { checkUrl } from './urls.js';

/** Everything a quote poster shows, already downloaded. `text` is raw message content. */
export interface QuoteParts {
  name: string;
  username: string;
  createdTimestamp: number;
  text: string;
  names: MentionNames;
  avatar: Buffer | null;
}

export interface QuoteResult {
  gif: Buffer;
  width: number;
  pages: number;
  /** index of the encode step that produced the result */
  step: number;
}

/** The poster, in pixels: a black card, the avatar on the left and the quote column on the right. */
export const quoteCard = {
  width: 640,
  height: 320,
  /** the avatar is a square as tall as the card, flush left */
  avatarSize: 320,
  /** fraction of the avatar's width where it starts fading into the black */
  fadeStart: 0.36,
  columnLeft: 300,
  columnWidth: 312,
  /** room kept above and below the text group */
  padding: 26,
  quoteSizes: [42, 38, 34, 31, 28, 26, 24, 22, 20, 19, 18, 17, 16, 15, 14],
  signatureSizes: [46, 42, 38, 34, 30, 26, 22, 18],
  /** the static theme's quote in Noto Sans: smaller, so the card keeps its margins */
  stillQuoteSizes: [28, 26, 24, 22, 21, 20, 19, 18, 17, 16, 15, 14],
  /** the static theme's `- Name`, in Noto Sans italic */
  stillSignatureSizes: [17, 16, 15, 14, 13],
  metaSize: 13,
  stillMetaSize: 10,
  /** gap between the quote and the signature, and between the signature and the meta line */
  quoteGap: 14,
  metaGap: 5,
} as const;

/** The default theme's colours. */
const classic: QuoteTheme = quoteThemes[defaultQuoteTheme];

/** Unicode block that stands in for each hidden character of a spoiler. */
const spoilerBlock = '█';

/**
 * The text of a message as it goes on a poster: markdown stripped, mentions resolved, spoilers
 * blocked out (one `█` per hidden character, whitespace kept so it wraps), spaces collapsed and
 * blank lines dropped. Plain text, not escaped. Throws when nothing is left, or when it is over
 * `limits.quoteChars` characters or `limits.quoteLines` lines: a quote is never cut, since that
 * could change what someone said.
 */
export function quoteText(raw: string, names: MentionNames): string {
  const runs = cleanMessageText(raw, names);
  // `cleanMessageText` ends a cut text with an ellipsis. Anything it cut is far over our limits,
  // but a whitespace-heavy text may shrink under them once collapsed, so check for the cut too.
  if (runs.length > 0 && runsText(runs).endsWith('…') && wasCut(raw, names)) {
    throw new ImagingError(messages.quoteTooLong);
  }
  const joined = runs
    .map((run) => (run.spoiler ? run.text.replace(/\S/gu, spoilerBlock) : run.text))
    .join('');
  const lines = joined
    .split('\n')
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .filter((line) => line.length > 0);
  const text = lines.join('\n');
  if (text.length === 0) throw new ImagingError(messages.quoteNoText);
  if (lines.length > limits.quoteLines || [...text].length > limits.quoteChars) {
    throw new ImagingError(messages.quoteTooLong);
  }
  return text;
}

/** A private use character `cleanMessageText` keeps; it only marks the end of a probe. */
const probeMark = '\u{E010}';

/**
 * Whether `cleanMessageText` cut `raw`: a marker appended to it survives to the end of the
 * cleaned text only when nothing was cut. Only called when the text ends with an ellipsis.
 */
function wasCut(raw: string, names: MentionNames): boolean {
  return !runsText(cleanMessageText(`${raw.trimEnd()}${probeMark}`, names)).endsWith(probeMark);
}

/** The UTC year of a timestamp, or the current one when it is not a valid time. */
export function quoteYear(ms: number): number {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? new Date().getUTCFullYear() : date.getUTCFullYear();
}

/**
 * Pango markup of the quote in curly quotation marks. Escapes the text; each run of spoiler blocks
 * becomes a bar of letters drawn in the bar's own colour (the block glyph is in none of the bundled
 * fonts, so it is never drawn itself).
 */
export function quoteMarkup(text: string, theme: QuoteTheme = classic): string {
  const body = spoilerMarkup(escapeMarkup(text), theme);
  return `<span foreground="${theme.quote}">${theme.still ? body : `“${body}”`}</span>`;
}

/** Escaped text with each run of spoiler blocks drawn as a bar (see {@link quoteMarkup}). */
export function spoilerMarkup(escaped: string, theme: QuoteTheme = classic): string {
  return escaped.replace(
    /█+/gu,
    (blocks) =>
      `<span foreground="${theme.spoiler}" background="${theme.spoiler}">${'n'.repeat([...blocks].length)}</span>`,
  );
}

export function signatureMarkup(name: string, theme: QuoteTheme = classic): string {
  const escaped = escapeMarkup(cleanName(name));
  return theme.still
    ? `<span foreground="${theme.signature}">- ${escaped}</span>`
    : `<span foreground="${theme.signature}">— ${escaped}</span>`;
}

/** `@handle  ·  year`, the handle without leading `@`s, escaped. */
export function metaText(username: string, createdTimestamp: number): string {
  const handle = cleanName(username).replace(/^@+/, '');
  return `@${escapeMarkup(handle)}  ·  ${quoteYear(createdTimestamp)}`;
}

export function metaMarkup(
  username: string,
  createdTimestamp: number,
  theme: QuoteTheme = classic,
): string {
  if (theme.still) {
    const handle = cleanName(username).replace(/^@+/, '');
    return `<span foreground="${theme.meta}">@${escapeMarkup(handle)}</span>`;
  }
  return `<span foreground="${theme.meta}" letter_spacing="600">${metaText(username, createdTimestamp)}</span>`;
}

interface Size {
  width: number;
  height: number;
}

/**
 * The index of the largest size (sizes run from largest to smallest) whose measurement fits in
 * `box`, found by binary search, which assumes a smaller size never measures larger. When even
 * the smallest does not fit, the last index with `fits: false`.
 */
export async function fitSize(
  sizes: readonly number[],
  box: Size,
  measure: (size: number) => Promise<Size>,
): Promise<{ index: number; fits: boolean }> {
  const fits = async (index: number) => {
    const m = await measure(sizes[index] ?? 0);
    return m.width <= box.width && m.height <= box.height;
  };
  let lo = 0;
  let hi = sizes.length - 1;
  if (hi < 0) return { index: 0, fits: false };
  if (!(await fits(hi))) return { index: hi, fits: false };
  // invariant: `hi` fits; find the first index that fits
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (await fits(mid)) hi = mid;
    else lo = mid + 1;
  }
  return { index: hi, fits: true };
}

/** A placed box, its left and top in canvas pixels. */
export interface Placed extends Size {
  left: number;
  top: number;
}

export interface QuoteLayout {
  quote: Placed;
  signature: Placed;
  meta: Placed;
}

/** Where the text column starts: right of the avatar, or left of it when it sits on the right. */
export function columnLeftFor(side: QuoteTheme['avatarSide']): number {
  const { width, columnLeft, columnWidth } = quoteCard;
  return side === 'left' ? columnLeft : width - columnLeft - columnWidth;
}

/**
 * Stacks the quote, signature and meta line, each centred in the column, the group centred
 * vertically. Every box is shrunk to the column and card (callers scale their images to the box
 * size) and clamped so nothing is placed outside the card.
 */
export function layoutQuote(
  quote: Size,
  signature: Size,
  meta: Size,
  side: QuoteTheme['avatarSide'] = 'left',
): QuoteLayout {
  const { width, height, columnWidth, quoteGap, metaGap } = quoteCard;
  const columnLeft = columnLeftFor(side);
  const clampSize = (size: Size): Size => ({
    width: Math.max(1, Math.min(size.width, columnWidth)),
    height: Math.max(1, Math.min(size.height, height)),
  });
  const q = clampSize(quote);
  const s = clampSize(signature);
  const m = clampSize(meta);
  const total = q.height + quoteGap + s.height + metaGap + m.height;
  let top = Math.round((height - total) / 2);
  const place = (size: Size): Placed => {
    const left = columnLeft + Math.round((columnWidth - size.width) / 2);
    const placed = {
      ...size,
      left: Math.max(0, Math.min(left, width - size.width)),
      top: Math.max(0, Math.min(top, height - size.height)),
    };
    return placed;
  };
  const qBox = place(q);
  top += q.height + quoteGap;
  const sBox = place(s);
  top += s.height + metaGap;
  const mBox = place(m);
  return { quote: qBox, signature: sBox, meta: mBox };
}

/** How tall the quote may be once the signature and meta line have their room. */
export function quoteBox(signature: Size, meta: Size): Size {
  const { height, padding, quoteGap, metaGap, columnWidth } = quoteCard;
  return {
    width: columnWidth,
    height: Math.max(1, height - 2 * padding - signature.height - meta.height - quoteGap - metaGap),
  };
}

/** One frame of the loop: how much of each layer shows. */
export interface QuoteFrame {
  /** milliseconds this frame is shown */
  delay: number;
  /** milliseconds from the start of the loop to this frame */
  time: number;
  /** opacity of the quote, 0 to 1 */
  quote: number;
  /** how far the writing wipe has revealed the quote, 0 to 1 */
  reveal: number;
  /** opacity of the signature and meta line, 0 to 1 */
  signature: number;
}

interface Phase {
  frames: number;
  delay: number;
  state: (step: number) => Omit<QuoteFrame, 'delay' | 'time'>;
}

/**
 * The loop: it starts on the finished card (held for about 2.5 s, so a still preview shows the
 * quote), fades the text out, writes the quote back in with a soft wipe and fades the signature
 * in, ending just before the finished card it started on.
 */
const phases: readonly Phase[] = [
  { frames: 12, delay: 210, state: () => ({ quote: 1, reveal: 1, signature: 1 }) },
  {
    frames: 5,
    delay: 70,
    state: (i) => {
      const a = 1 - (i + 1) / 5;
      return { quote: a, reveal: 1, signature: a };
    },
  },
  { frames: 1, delay: 280, state: () => ({ quote: 0, reveal: 0, signature: 0 }) },
  { frames: 14, delay: 80, state: (i) => ({ quote: 1, reveal: (i + 1) / 14, signature: 0 }) },
  { frames: 5, delay: 90, state: (i) => ({ quote: 1, reveal: 1, signature: (i + 1) / 6 }) },
];

export function quoteTimeline(): QuoteFrame[] {
  const frames: QuoteFrame[] = [];
  let time = 0;
  for (const phase of phases) {
    for (let i = 0; i < phase.frames; i++) {
      frames.push({ delay: phase.delay, time, ...phase.state(i) });
      time += phase.delay;
    }
  }
  return frames;
}

/** A dust mote, drifting up and fading in and out a whole number of times per loop. */
export interface Mote {
  x: number;
  /** the bottom of its rise */
  y: number;
  rise: number;
  /** rises per loop */
  cycles: number;
  phase: number;
  sway: number;
  swayCycles: number;
  swayPhase: number;
  radius: number;
  brightness: number;
  twinkleCycles: number;
  twinklePhase: number;
}

/** Mulberry32: a small seeded PRNG, so the dust is the same on every render of a quote. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a of a string, the dust seed. */
export function seedOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function makeMotes(seed: number, count = 22): Mote[] {
  const random = prng(seed);
  const pick = (min: number, max: number) => min + random() * (max - min);
  const motes: Mote[] = [];
  for (let i = 0; i < count; i++) {
    motes.push({
      // more of them over the dark side, where they show
      x: random() < 0.65 ? pick(250, quoteCard.width - 8) : pick(8, 250),
      y: pick(60, quoteCard.height + 10),
      rise: pick(50, 120),
      cycles: random() < 0.7 ? 1 : 2,
      phase: random(),
      sway: pick(2, 9),
      swayCycles: 1 + Math.floor(random() * 2),
      swayPhase: random(),
      radius: pick(0.8, 1.9),
      brightness: pick(0.45, 0.95),
      twinkleCycles: 2 + Math.floor(random() * 3),
      twinklePhase: random(),
    });
  }
  return motes;
}

/**
 * Where a mote is and how bright at loop position `t` (0 to 1). Every term is periodic in whole
 * cycles of `t`, so `t = 0` and `t = 1` agree and the loop is seamless.
 */
export function motePosition(mote: Mote, t: number): { x: number; y: number; alpha: number } {
  const life = (((mote.phase + mote.cycles * t) % 1) + 1) % 1;
  const tau = 2 * Math.PI;
  return {
    x: mote.x + mote.sway * Math.sin(tau * (mote.swayCycles * t + mote.swayPhase)),
    y: mote.y - life * mote.rise,
    alpha:
      mote.brightness *
      Math.sin(Math.PI * life) ** 0.8 *
      (0.7 + 0.3 * Math.sin(tau * (mote.twinkleCycles * t + mote.twinklePhase))),
  };
}

/** A horizontal stretch of text rows: one line of the quote, with where its ink starts and ends. */
export interface Band {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * The lines of rendered text, found from the empty rows between them. Bands too short to be a
 * line (an i's dot or an accent above a line without tall letters) join the band below them.
 * Every row belongs to a band: rows between two lines go to the nearer one.
 */
export function lineBands(
  alpha: (x: number, y: number) => number,
  size: Size,
  minLine: number,
): Band[] {
  const raw: Band[] = [];
  let current: Band | null = null;
  for (let y = 0; y < size.height; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < size.width; x++) {
      if (alpha(x, y) > 8) {
        if (left < 0) left = x;
        right = x;
      }
    }
    if (left < 0) {
      current = null;
      continue;
    }
    if (current) {
      current.bottom = y;
      current.left = Math.min(current.left, left);
      current.right = Math.max(current.right, right);
    } else {
      current = { top: y, bottom: y, left, right };
      raw.push(current);
    }
  }
  const merged: Band[] = [];
  let carry: Band | null = null;
  for (const band of raw) {
    const joined: Band = carry
      ? {
          top: carry.top,
          bottom: band.bottom,
          left: Math.min(carry.left, band.left),
          right: Math.max(carry.right, band.right),
        }
      : band;
    if (joined.bottom - joined.top + 1 < minLine) carry = joined;
    else {
      merged.push(joined);
      carry = null;
    }
  }
  if (carry) {
    const last = merged.pop();
    merged.push(
      last
        ? {
            top: last.top,
            bottom: carry.bottom,
            left: Math.min(last.left, carry.left),
            right: Math.max(last.right, carry.right),
          }
        : carry,
    );
  }
  if (merged.length === 0)
    return [{ top: 0, bottom: size.height - 1, left: 0, right: size.width - 1 }];
  // Close the gaps: each band reaches halfway to its neighbours, the outer ones to the edges.
  return merged.map((band, i) => {
    const prev = merged[i - 1];
    const next = merged[i + 1];
    return {
      ...band,
      top: prev ? Math.floor((prev.bottom + band.top) / 2) + 1 : 0,
      bottom: next ? Math.floor((band.bottom + next.top) / 2) : size.height - 1,
    };
  });
}

/**
 * The shortest ink a line of quote text at `fontSize` has: 40% of the size, below the x-height
 * (about half) and above any dot, accent or quotation mark, so those join their line.
 */
export function minLineHeight(fontSize: number): number {
  return Math.max(2, Math.round(fontSize * 0.4));
}

/** Soft edge of the writing wipe, in pixels. */
const wipeSoftness = 22;

/**
 * Where the writing wipe is at `reveal` (0 to 1): the lines are written one after another in
 * reading order, each from its first ink to its last, so the head moves at one speed throughout.
 * Returns the band being written and the head's x, or `null` before the start and after the end.
 */
export function wipeHead(
  bands: readonly Band[],
  reveal: number,
): { band: number; x: number } | null {
  const lengths = bands.map((band) => band.right - band.left + 1 + wipeSoftness);
  const total = lengths.reduce((sum, length) => sum + length, 0);
  let distance = reveal * total;
  if (reveal <= 0 || reveal >= 1) return null;
  for (const [i, band] of bands.entries()) {
    const length = lengths[i] ?? 0;
    if (distance < length) return { band: i, x: band.left + distance };
    distance -= length;
  }
  return null;
}

/** How much of the pixel at `x` in band `band` the wipe shows, 0 to 1. */
export function wipeCoverage(
  head: { band: number; x: number } | null,
  reveal: number,
  band: number,
  x: number,
): number {
  if (head === null) return reveal >= 1 ? 1 : 0;
  if (band < head.band) return 1;
  if (band > head.band) return 0;
  return Math.min(1, Math.max(0, (head.x - x) / wipeSoftness));
}

/** An RGBA image placed on a frame, its left and top in frame pixels. */
export interface Layer {
  data: Buffer;
  width: number;
  height: number;
  left: number;
  top: number;
}

const sharpTimeout = { seconds: limits.jobTimeoutMs / 1000 };

export async function renderText(
  markup: string,
  font: string,
  options: { width?: number; align?: 'left' | 'centre' } = {},
): Promise<Raster> {
  await ensureFonts();
  const { data, info } = await sharp({
    text: {
      text: markup,
      font,
      rgba: true,
      dpi: 72,
      ...(options.width === undefined ? {} : { width: options.width, wrap: 'word-char' as const }),
      align: options.align ?? 'centre',
    },
  })
    .timeout(sharpTimeout)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** How far {@link slant} leans: the run across per pixel up, about 12 degrees, like an oblique. */
const slantShear = 0.21;

/**
 * `raster` leant to the right like italics (an affine shear, top rows furthest), wider by its lean.
 * The static quote's signature is set this way rather than in an italic face (see `messageFontFiles`).
 */
export async function slant(raster: Raster): Promise<Raster> {
  const { data, info } = await sharp(raster.data, {
    raw: { width: raster.width, height: raster.height, channels: 4 },
  })
    .timeout(sharpTimeout)
    // x' = x - shear * y: rows lean left going down; sharp crops to the transformed bounds
    .affine([1, -slantShear, 0, 1], { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Scales a raster down (never up) to fit `box`, keeping its aspect. */
export async function shrinkTo(raster: Raster, box: Size): Promise<Raster> {
  if (raster.width <= box.width && raster.height <= box.height) return raster;
  const { data, info } = await sharp(raster.data, {
    raw: { width: raster.width, height: raster.height, channels: 4 },
  })
    .timeout(sharpTimeout)
    .resize(box.width, box.height, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Renders at the largest of `sizes` that fits `box`, shrinking the smallest when even it does not.
 * `size` is the font size as drawn, after any shrinking.
 */
async function renderFitted(
  sizes: readonly number[],
  box: Size,
  render: (size: number) => Promise<Raster>,
): Promise<Raster & { size: number }> {
  const cache = new Map<number, Raster>();
  const measure = async (size: number) => {
    const hit = cache.get(size);
    if (hit) return hit;
    const raster = await render(size);
    cache.set(size, raster);
    return raster;
  };
  const { index } = await fitSize(sizes, box, measure);
  const size = sizes[index] ?? sizes[0] ?? 16;
  const rendered = await measure(size);
  const fitted = await shrinkTo(rendered, box);
  return { ...fitted, size: (size * fitted.height) / rendered.height };
}

/**
 * The placeholder portrait: a soft silhouette in a dim spotlight, in the theme's colours (the
 * classic one keeps its original grey spotlight and shaded figure).
 */
function placeholderSvg(size: number, theme: QuoteTheme): Buffer {
  const { figure, backdrop } = theme.placeholder;
  const isClassic = theme === classic;
  const [glow, edge] = isClassic ? ['#3a3a3a', '#060606'] : [backdrop, backdrop];
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 320 320">` +
      '<defs><radialGradient id="g" cx="50%" cy="42%" r="62%">' +
      `<stop offset="0" stop-color="${glow}"/><stop offset="1" stop-color="${edge}"/></radialGradient>` +
      '<linearGradient id="s" x1="0" y1="0" x2="0" y2="1">' +
      `<stop offset="0" stop-color="${figure}"/><stop offset="1" stop-color="${isClassic ? backdrop : figure}"/></linearGradient></defs>` +
      '<rect width="320" height="320" fill="url(#g)"/>' +
      '<circle cx="160" cy="132" r="54" fill="url(#s)"/>' +
      '<path d="M40 330 C48 240 100 205 160 205 C220 205 272 240 280 330 Z" fill="url(#s)"/>' +
      '</svg>',
  );
}

/**
 * The avatar as an opaque RGB square of `size` pixels, drawn the theme's way (greyscale, duotone or
 * colour), or the placeholder when there is none or it does not decode.
 */
export async function portrait(
  input: Buffer | null,
  size: number,
  theme: QuoteTheme,
): Promise<Buffer> {
  const { avatar } = theme;
  const draw = async (source: Buffer): Promise<Buffer> => {
    let pipeline = sharp(source, { limitInputPixels: limits.maxSourceSide ** 2, pages: 1 })
      .timeout(sharpTimeout)
      .resize(size, size, { fit: 'cover', position: 'attention' })
      .flatten({ background: '#000000' });
    pipeline =
      avatar.kind === 'colour'
        ? pipeline.modulate({ saturation: avatar.saturation })
        : pipeline.greyscale().linear(1.08, -6);
    const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
    const rgb = Buffer.alloc(size * size * 3);
    const shadow = avatar.kind === 'duotone' ? hexRgb(avatar.shadow) : null;
    const highlight = avatar.kind === 'duotone' ? hexRgb(avatar.highlight) : null;
    for (let i = 0; i < size * size; i++) {
      for (let c = 0; c < 3; c++) {
        const v = data[i * info.channels + (info.channels >= 3 ? c : 0)] ?? 0;
        const low = shadow?.[c];
        const high = highlight?.[c];
        rgb[i * 3 + c] =
          low === undefined || high === undefined ? v : Math.round(low + ((high - low) * v) / 255);
      }
    }
    return rgb;
  };
  if (input) {
    try {
      return await draw(input);
    } catch {
      // fall through to the placeholder
    }
  }
  return draw(placeholderSvg(size, theme));
}

/**
 * How much of the avatar shows at column `x`: full on the left up to `fadeStart` of its width,
 * then easing into the card.
 */
export function avatarFade(x: number, fadeStart: number = quoteCard.fadeStart): number {
  const u = x / quoteCard.avatarSize;
  if (u <= fadeStart) return 1;
  if (u >= 1) return 0;
  const k = (u - fadeStart) / (1 - fadeStart);
  // smoothstep, then a little steeper so the last third is nearly black
  const s = k * k * (3 - 2 * k);
  return (1 - s) ** 1.4;
}

/**
 * The theme's background as an opaque RGBA frame: a solid fill, or a gradient from the top left
 * corner to the bottom right one, drawn through SVG.
 */
export async function themeBackground(theme: QuoteTheme, width: number, height: number) {
  const [first] = theme.background;
  if (theme.background.length === 1 && first) {
    const [r, g, b] = hexRgb(first);
    const canvas = Buffer.alloc(width * height * 4);
    for (let i = 0; i < canvas.length; i += 4) {
      canvas[i] = r;
      canvas[i + 1] = g;
      canvas[i + 2] = b;
      canvas[i + 3] = 255;
    }
    return canvas;
  }
  const last = theme.background.length - 1;
  const stops = theme.background
    .map((color, i) => `<stop offset="${last === 0 ? 0 : i / last}" stop-color="${color}"/>`)
    .join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<defs><linearGradient id="b" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${width}" y2="${height}">${stops}</linearGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="url(#b)"/></svg>`;
  return sharp(Buffer.from(svg)).timeout(sharpTimeout).ensureAlpha().raw().toBuffer();
}

/** The card with the faded avatar on the theme's side, opaque RGBA. */
async function background(avatar: Buffer | null, theme: QuoteTheme): Promise<Buffer> {
  const { width, height, avatarSize } = quoteCard;
  const [canvas, data] = await Promise.all([
    themeBackground(theme, width, height),
    portrait(avatar, avatarSize, theme),
  ]);
  const right = theme.avatarSide === 'right';
  const left = right ? width - avatarSize : 0;
  // the avatar fades towards the text: mirrored when it sits on the right
  const fade = Array.from(
    { length: avatarSize },
    (_, x) => avatarFade(right ? avatarSize - 1 - x : x, theme.fadeStart) * 0.92,
  );
  for (let y = 0; y < Math.min(avatarSize, height); y++) {
    for (let x = 0; x < Math.min(avatarSize, width); x++) {
      const f = fade[x] ?? 0;
      const o = (y * width + left + x) * 4;
      const s = (y * avatarSize + x) * 3;
      for (let c = 0; c < 3; c++) {
        const d = canvas[o + c] ?? 0;
        canvas[o + c] = Math.round(d + ((data[s + c] ?? 0) - d) * f);
      }
    }
  }
  return canvas;
}

/**
 * Draws `layer` over `out` (an RGBA frame `frameWidth` wide and `frameHeight` tall) with each
 * pixel's opacity scaled by `cover`.
 */
export function blendLayer(
  out: Buffer,
  frame: Size,
  layer: Layer,
  cover: (x: number, y: number) => number,
): void {
  const { width, height } = frame;
  for (let y = 0; y < layer.height; y++) {
    const cy = layer.top + y;
    if (cy < 0 || cy >= height) continue;
    for (let x = 0; x < layer.width; x++) {
      const cx = layer.left + x;
      if (cx < 0 || cx >= width) continue;
      const s = (y * layer.width + x) * 4;
      const srcAlpha = layer.data[s + 3] ?? 0;
      if (srcAlpha === 0) continue;
      const a = (srcAlpha / 255) * cover(x, y);
      if (a <= 0) continue;
      const o = (cy * width + cx) * 4;
      for (let c = 0; c < 3; c++) {
        const d = out[o + c] ?? 0;
        out[o + c] = Math.round(d + ((layer.data[s + c] ?? 0) - d) * a);
      }
    }
  }
}

/**
 * A soft glow of the theme's dust colour centred at (x, y). A lighten blend on dark themes (dust
 * brightens what is behind it and never darkens text), a darken blend on light ones.
 */
export function drawGlow(
  out: Buffer,
  frame: Size,
  dust: QuoteTheme['dust'],
  glow: { x: number; y: number; radius: number; alpha: number },
): void {
  const { x, y, radius, alpha } = glow;
  if (alpha <= 0.01) return;
  const { width, height } = frame;
  const reach = Math.ceil(radius * 3);
  const keep = dust.blend === 'lighten' ? Math.max : Math.min;
  for (let py = Math.floor(y) - reach; py <= Math.ceil(y) + reach; py++) {
    if (py < 0 || py >= height) continue;
    for (let px = Math.floor(x) - reach; px <= Math.ceil(x) + reach; px++) {
      if (px < 0 || px >= width) continue;
      const d2 = (px - x) ** 2 + (py - y) ** 2;
      const a = alpha * Math.exp(-d2 / (2 * radius * radius));
      if (a < 0.02) continue;
      const o = (py * width + px) * 4;
      for (let c = 0; c < 3; c++) {
        const d = out[o + c] ?? 0;
        out[o + c] = keep(d, Math.round(d + ((dust.color[c] ?? 0) - d) * a));
      }
    }
  }
}

export const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Draws every frame of the loop into one RGBA strip. */
async function drawFrames(
  base: Buffer,
  layers: { quote: Layer; signature: Layer; meta: Layer },
  /** the quote's font size in pixels */
  fontSize: number,
  seed: number,
  theme: QuoteTheme,
  signal?: AbortSignal,
): Promise<Frames> {
  const timeline = quoteTimeline();
  const total = timeline.reduce((sum, frame) => sum + frame.delay, 0);
  const frameBytes = base.length;
  const data = Buffer.alloc(frameBytes * timeline.length);
  const { quote, signature, meta } = layers;
  const bands = lineBands(
    (x, y) => quote.data[(y * quote.width + x) * 4 + 3] ?? 0,
    quote,
    minLineHeight(fontSize),
  );
  // the band of each quote row
  const rowBand = new Int32Array(quote.height);
  for (const [i, band] of bands.entries()) {
    for (let y = band.top; y <= band.bottom; y++) rowBand[y] = i;
  }
  const motes = makeMotes(seed);
  // the motes gather over the text side, which is the left one when the avatar is on the right
  const moteX = (x: number) => (theme.avatarSide === 'right' ? quoteCard.width - x : x);
  for (const [page, frame] of timeline.entries()) {
    signal?.throwIfAborted();
    const out = data.subarray(page * frameBytes, (page + 1) * frameBytes);
    base.copy(out);
    if (frame.quote > 0 && frame.reveal > 0) {
      const head = wipeHead(bands, frame.reveal);
      blendLayer(
        out,
        quoteCard,
        quote,
        (x, y) => frame.quote * wipeCoverage(head, frame.reveal, rowBand[y] ?? 0, x),
      );
      const band = head ? bands[head.band] : undefined;
      if (head && band) {
        // the nib: a small glint just behind the wipe's edge
        const nibX = quote.left + Math.min(head.x - wipeSoftness / 2, band.right);
        const nibY = quote.top + (band.top + band.bottom) / 2;
        drawGlow(out, quoteCard, theme.dust, { x: nibX, y: nibY, radius: 2.6, alpha: 0.75 });
      }
    }
    if (frame.signature > 0) {
      const a = frame.signature;
      // the signature settles into place as it appears
      const lift = Math.round((1 - a) * 4);
      blendLayer(out, quoteCard, { ...signature, top: signature.top + lift }, () => a);
      blendLayer(out, quoteCard, meta, () => a);
    }
    const t = frame.time / total;
    for (const mote of motes) {
      const p = motePosition(mote, t);
      drawGlow(out, quoteCard, theme.dust, {
        x: moteX(p.x),
        y: p.y,
        radius: mote.radius,
        alpha: p.alpha,
      });
    }
    await tick();
  }
  return {
    data,
    width: quoteCard.width,
    pageHeight: quoteCard.height,
    pages: timeline.length,
    delay: timeline.map((frame) => frame.delay),
    loop: 0,
  };
}

/** The finished card as one still frame: every layer drawn in full over `base`, no dust. */
export function stillFrame(base: Buffer, size: Size, layers: readonly Layer[]): Frames {
  const data = Buffer.from(base);
  for (const layer of layers) blendLayer(data, size, layer, () => 1);
  return { data, width: size.width, pageHeight: size.height, pages: 1, delay: [0], loop: 0 };
}

interface EncodeStep {
  tuning?: GifTuning;
  halve?: boolean;
}

/** Cheaper encodes, tried in order until the GIF fits; the first is `encodeGif`'s own (effort 4). */
const steps: readonly EncodeStep[] = [
  {},
  { tuning: { dither: 0, interFrameMaxError: 12, effort: 4 } },
  { tuning: { dither: 0, interFrameMaxError: 24, effort: 4 }, halve: true },
];

/**
 * Encodes `frames` with the cheapest step that fits `maxBytes`, or throws `outputTooBig`. Shared by
 * the single quote and the conversation. Each encode stops at the job's `deadline`
 * (`performance.now()` ms).
 */
export async function encodeQuoteFrames(
  frames: Frames,
  maxBytes: number,
  signal?: AbortSignal,
  deadline?: number,
): Promise<QuoteResult> {
  for (const [step, rung] of steps.entries()) {
    signal?.throwIfAborted();
    const current = rung.halve ? halveFrames(frames) : frames;
    const gif = await encodeGif(current, rung.tuning, timeLeft(deadline));
    if (gif.length <= maxBytes) {
      return { gif, width: current.width, pages: current.pages, step };
    }
  }
  signal?.throwIfAborted();
  throw new ImagingError(messages.outputTooBig);
}

export interface QuoteOptions {
  signal?: AbortSignal;
  /** the job's deadline (`performance.now()` ms): each encode stops there */
  deadline?: number;
  maxBytes?: number;
  /** the look of the card, `classic` by default */
  theme?: QuoteThemeName;
}

/**
 * Draws the poster and encodes it as a looping GIF that starts on the finished card. Throws the
 * {@link quoteText} errors, and `outputTooBig` when no encode step fits `maxBytes`.
 */
export async function composeQuote(
  parts: QuoteParts,
  options: QuoteOptions = {},
): Promise<QuoteResult> {
  const { signal } = options;
  const maxBytes = options.maxBytes ?? limits.outputBytes;
  const theme: QuoteTheme = quoteThemes[options.theme ?? defaultQuoteTheme];
  const text = quoteText(parts.text, parts.names);
  signal?.throwIfAborted();
  const { columnWidth, height } = quoteCard;

  // the static theme is set in Noto Sans throughout, its signature small
  const still = theme.still === true;
  const [base, signatureRaster, metaRaster] = await Promise.all([
    background(parts.avatar, theme),
    renderFitted(
      still ? quoteCard.stillSignatureSizes : quoteCard.signatureSizes,
      { width: columnWidth, height: 64 },
      async (size) => {
        const raster = await renderText(
          signatureMarkup(parts.name, theme),
          (still ? messageFont : signatureFont)(size),
        );
        return still ? slant(raster) : raster;
      },
    ),
    renderText(
      metaMarkup(parts.username, parts.createdTimestamp, theme),
      messageFont(still ? quoteCard.stillMetaSize : quoteCard.metaSize),
    ).then((raster) => shrinkTo(raster, { width: columnWidth, height: height / 8 })),
  ]);
  signal?.throwIfAborted();
  const markup = quoteMarkup(text, theme);
  const quoteRaster = await renderFitted(
    still ? quoteCard.stillQuoteSizes : quoteCard.quoteSizes,
    quoteBox(signatureRaster, metaRaster),
    (size) => renderText(markup, (still ? messageFont : quoteFont)(size), { width: columnWidth }),
  );
  signal?.throwIfAborted();

  const layout = layoutQuote(quoteRaster, signatureRaster, metaRaster, theme.avatarSide);
  const layers = {
    quote: { ...quoteRaster, left: layout.quote.left, top: layout.quote.top },
    signature: { ...signatureRaster, left: layout.signature.left, top: layout.signature.top },
    meta: { ...metaRaster, left: layout.meta.left, top: layout.meta.top },
  };
  const frames = still
    ? stillFrame(base, quoteCard, [layers.quote, layers.signature, layers.meta])
    : await drawFrames(
        base,
        layers,
        quoteRaster.size,
        seedOf(`${parts.username}\n${text}`),
        theme,
        signal,
      );
  return encodeQuoteFrames(frames, maxBytes, signal, options.deadline);
}

/**
 * Downloads an avatar best effort: `null` (the placeholder) when there is none, it is off the
 * allowlist or the download fails. Only an abort is thrown.
 */
export async function downloadAvatar(
  url: string | null,
  options: { fetch: Fetcher; signal?: AbortSignal },
): Promise<Buffer | null> {
  const check = url ? checkUrl(url) : null;
  if (!check?.ok) return null;
  return downloadImage(check, options).catch((error: unknown) => {
    if (options.signal?.aborted) throw error;
    return null;
  });
}

/**
 * Checks the text first (so a message with nothing to quote fails before any download), then
 * downloads the avatar best effort (a failure draws the placeholder) and draws the poster.
 */
export async function renderQuote(
  snapshot: MessageSnapshot,
  options: { fetch: Fetcher; signal?: AbortSignal; deadline?: number; theme?: QuoteThemeName },
): Promise<QuoteResult> {
  quoteText(snapshot.message.content, snapshot.names);
  const avatar = await downloadAvatar(snapshot.author.avatarUrl, options);
  options.signal?.throwIfAborted();
  return composeQuote(
    {
      name: snapshot.author.name,
      username: snapshot.author.username,
      createdTimestamp: snapshot.createdTimestamp,
      text: snapshot.message.content,
      names: snapshot.names,
      avatar,
    },
    {
      signal: options.signal,
      deadline: options.deadline,
      ...(options.theme ? { theme: options.theme } : {}),
    },
  );
}
