import sharp from 'sharp';
import {
  blendOver,
  captionFontFile,
  ensureFonts,
  escapeMarkup,
  limits,
  type Raster,
  renderTextRaster,
} from '../imaging/index.js';

/**
 * Drawing helpers shared by the ship card and the action animations. Everything is procedural:
 * shapes are SVG rendered by sharp, text is Pango with the bundled fonts (production has no
 * system fonts, so SVG `<text>` would draw nothing there), and layers are composited with
 * `blendOver`.
 */

/** An SVG document rendered to straight-alpha RGBA at its own size. */
export async function svgRaster(svg: string): Promise<Raster> {
  const { data, info } = await sharp(Buffer.from(svg))
    .timeout({ seconds: limits.jobTimeoutMs / 1000 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** `<svg>` root of `width` x `height` drawing a `viewWidth` x `viewHeight` scene. */
export function svgDocument(
  width: number,
  height: number,
  viewWidth: number,
  viewHeight: number,
  body: string,
): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${viewWidth} ${viewHeight}">${body}</svg>`;
}

/** `blendOver` at a rounded position: a fractional offset would index between pixels. */
export function blendAt(
  dst: Buffer,
  page: { width: number; height: number },
  src: Raster,
  left: number,
  top: number,
): void {
  blendOver(dst, page, src, Math.round(left), Math.round(top));
}

/** A heart in a 100 x 100 box, its point at the bottom (y 90) and its notch at the top (y 20). */
export const heartPath =
  'M50 90 C22 70 4 52 4 32 C4 16 16 6 30 6 C40 6 47 12 50 20 C53 12 60 6 70 6 C84 6 96 16 96 32 C96 52 78 70 50 90 Z';

/** A small deterministic random sequence in [0, 1) (mulberry32), for decoration that never changes. */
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

const hex = (color: string) => {
  const value = Number.parseInt(color.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255] as const;
};

/** Disc offsets within `radius`, the brush of an outline. */
function disc(radius: number): [number, number][] {
  const points: [number, number][] = [];
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++)
      if (x * x + y * y <= radius * radius) points.push([x, y]);
  }
  return points;
}

export interface LabelStyle {
  size: number;
  /** wrap width, outline included */
  width: number;
  fill: string;
  /** outline colour; none when left out */
  outline?: string;
  /** outline radius in pixels (default: a twelfth of the size) */
  stroke?: number;
  /** Pango font description; default `labelFont` */
  font?: string;
}

/**
 * Barlow Condensed Black, then Noto Sans (Cyrillic, Greek and the Latin Barlow lacks), then Noto
 * Emoji: only bundled fonts, the ones `coverage.ts` checks a name against.
 */
export function labelFont(size: number): string {
  return `Barlow Condensed, Noto Sans, Noto Emoji, Black ${size}`;
}

/** Noto Sans SemiBold (a bundled weight) with the emoji fallback, for plain lines. */
export function plainFont(size: number): string {
  return `Noto Sans, Noto Emoji, SemiBold ${size}`;
}

/**
 * Plain text (escaped here) as a raster in one colour with an optional outline: the meme look, in
 * any colours. Fonts are registered first (`ensureFonts`).
 */
export async function label(text: string, style: LabelStyle): Promise<Raster> {
  await ensureFonts();
  const radius = style.outline ? Math.max(1, style.stroke ?? Math.round(style.size / 12)) : 0;
  const glyphs = await renderTextRaster(`<span foreground="white">${escapeMarkup(text)}</span>`, {
    font: style.font ?? labelFont(style.size),
    fontfile: captionFontFile,
    width: Math.max(1, style.width - 2 * radius),
  });
  const width = glyphs.width + 2 * radius;
  const height = glyphs.height + 2 * radius;
  const outline = new Uint8Array(width * height);
  if (radius > 0) {
    const brush = disc(radius);
    for (let y = 0; y < glyphs.height; y++) {
      for (let x = 0; x < glyphs.width; x++) {
        const a = glyphs.data[(y * glyphs.width + x) * 4 + 3] ?? 0;
        if (a === 0) continue;
        for (const [ox, oy] of brush) {
          const i = (y + radius + oy) * width + x + radius + ox;
          if (a > (outline[i] ?? 0)) outline[i] = a;
        }
      }
    }
  }
  const [fr, fg, fb] = hex(style.fill);
  const [or, og, ob] = hex(style.outline ?? '#000000');
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const gx = x - radius;
      const gy = y - radius;
      const inside = gx >= 0 && gy >= 0 && gx < glyphs.width && gy < glyphs.height;
      const t = inside ? (glyphs.data[(gy * glyphs.width + gx) * 4 + 3] ?? 0) / 255 : 0;
      const o = (outline[y * width + x] ?? 0) / 255;
      const a = t + o * (1 - t);
      if (a === 0) continue;
      const i = (y * width + x) * 4;
      data[i] = Math.round((fr * t + or * o * (1 - t)) / a);
      data[i + 1] = Math.round((fg * t + og * o * (1 - t)) / a);
      data[i + 2] = Math.round((fb * t + ob * o * (1 - t)) / a);
      data[i + 3] = Math.round(a * 255);
    }
  }
  return { data, width, height };
}

/**
 * The largest of `sizes` whose label fits in `box` (on one line when `oneLine`), else the
 * smallest one, shrunk to fit.
 */
export async function fittedLabel(
  text: string,
  sizes: readonly number[],
  box: { width: number; height: number },
  style: Omit<LabelStyle, 'size' | 'width'>,
  oneLine = false,
): Promise<Raster> {
  let last: Raster | undefined;
  for (const size of sizes) {
    // Measure unwrapped when it must stay on one line: a wrap would hide an overflow.
    const raster = await label(text, { ...style, size, width: oneLine ? 4000 : box.width });
    last = raster;
    if (raster.width <= box.width && raster.height <= box.height) return raster;
  }
  if (!last) throw new Error('no sizes');
  const scale = Math.min(box.width / last.width, box.height / last.height);
  const width = Math.max(1, Math.floor(last.width * scale));
  const height = Math.max(1, Math.floor(last.height * scale));
  const data = await sharp(last.data, {
    raw: { width: last.width, height: last.height, channels: 4 },
  })
    .resize(width, height, { fit: 'fill' })
    .raw()
    .toBuffer();
  return { data, width, height };
}

/** A raster resized by `scale` (at least 1 pixel a side), for text that pops or squashes. */
export async function scaled(raster: Raster, sx: number, sy = sx): Promise<Raster> {
  const width = Math.max(1, Math.round(raster.width * sx));
  const height = Math.max(1, Math.round(raster.height * sy));
  if (width === raster.width && height === raster.height) return raster;
  const data = await sharp(raster.data, {
    raw: { width: raster.width, height: raster.height, channels: 4 },
  })
    .resize(width, height, { fit: 'fill' })
    .raw()
    .toBuffer();
  return { data, width, height };
}
