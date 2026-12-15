import { messageFont, quoteFont } from '../fonts.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  sampleFrames,
} from '../frames.js';
import { blendOver, forRowSlices, type Raster } from '../raster.js';
import {
  clamp,
  ensureTemplateFonts,
  fractalNoise,
  framePhoto,
  photoBox,
  svgDoc,
  svgRaster,
} from './draw.js';
import { displayMarkup, oneLine, textBlock } from './paper.js';

/** Width of the painting inside its frame, for a scene `width` wide. */
export function paintingPhotoWidth(width: number): number {
  return Math.max(16, Math.round(width * 0.6));
}

/** The painting's box in a scene `width` wide, for a source of this shape. */
export function paintingBox(width: number, source: Pick<Frames, 'width' | 'pageHeight'>) {
  return photoBox(source, paintingPhotoWidth(width), 0.6, 1.4);
}

/**
 * Where the painting and its placard go in a scene `width` wide around a box `boxHeight` tall
 * with a placard `placardHeight` tall, and the scene's height.
 */
export function paintingLayout(width: number, boxHeight: number, placardHeight: number) {
  const u = width / 100;
  const frame = Math.round(8 * u);
  const top = Math.round(9 * u + frame);
  const placardTop = top + boxHeight + frame + Math.round(5 * u);
  return { u, frame, top, placardTop, height: placardTop + placardHeight + Math.round(7 * u) };
}

/**
 * The pixels of an animated scene for a rung `maxWidth` wide and a source of this shape, with its
 * placard measured (the decode's frame cap: exactly the scene `applyPainting` draws).
 */
export async function paintingPixels(
  maxWidth: number,
  caption: string,
  source: Pick<Frames, 'width' | 'pageHeight'>,
): Promise<number> {
  await ensureTemplateFonts();
  const width = Math.round(maxWidth * paintingAnimatedScale);
  const placard = await placardText(width, caption);
  return width * paintingLayout(width, paintingBox(width, source).height, placard.height).height;
}

/** An animated source makes a scene this share of the rung's width. */
export const paintingAnimatedScale = 0.75;

/** Gold, light to dark, for the bands of the frame. */
const gold = ['#fff1b8', '#e8c35e', '#b98a2c', '#7a5516', '#4a3108'];

/** One band of a mitred frame: four trapezoids lit from the top left. */
function band(
  outer: { left: number; top: number; right: number; bottom: number },
  depth: number,
  light: string,
  mid: string,
  dark: string,
): string {
  const { left: l, top: t, right: r, bottom: b } = outer;
  const d = depth;
  const poly = (points: number[][], fill: string) =>
    `<polygon points="${points.map(([x, y]) => `${(x ?? 0).toFixed(1)},${(y ?? 0).toFixed(1)}`).join(' ')}" fill="${fill}"/>`;
  return (
    poly(
      [
        [l, t],
        [r, t],
        [r - d, t + d],
        [l + d, t + d],
      ],
      light,
    ) +
    poly(
      [
        [l, t],
        [l + d, t + d],
        [l + d, b - d],
        [l, b],
      ],
      mid,
    ) +
    poly(
      [
        [r, t],
        [r, b],
        [r - d, b - d],
        [r - d, t + d],
      ],
      dark,
    ) +
    poly(
      [
        [l, b],
        [l + d, b - d],
        [r - d, b - d],
        [r, b],
      ],
      dark,
    )
  );
}

/**
 * The placard's title (the caption on one paragraph, "Untitled" when empty) and medium line, and
 * the placard's size from their measured ink: as wide as the text needs, up to 70% of the scene,
 * the title wrapping onto up to three lines at a legible size before it shrinks.
 */
export async function placardText(width: number, caption: string) {
  const u = width / 100;
  const padX = Math.round(Math.max(6, 2.4 * u));
  const padY = Math.round(Math.max(4, 1.8 * u));
  const maxInner = Math.round(width * 0.7) - 2 * padX;
  const size = Math.max(12, Math.round(3.8 * u));
  const title = await textBlock(
    caption.replace(/\s*\n\s*/g, ' ').trim() || 'Untitled',
    { font: quoteFont, color: '#2b2418', markup: displayMarkup },
    { size, minSize: Math.max(10, Math.round(size * 0.75)), width: maxInner, maxLines: 3 },
  );
  const medium = await oneLine('Oil on canvas', {
    font: messageFont(Math.max(9, Math.round(2.4 * u))),
    color: '#5a5040',
    maxWidth: maxInner,
  });
  const gap = Math.round(Math.max(3, 1.2 * u)) + 2;
  const inner = Math.max(title.width, medium.width, Math.round(26 * u));
  return {
    title,
    medium,
    padY,
    mediumTop: padY + title.height + gap,
    width: Math.min(Math.round(width * 0.7), inner + 2 * padX),
    height: padY + title.height + gap + medium.height + padY,
  };
}

/**
 * The painting frame: a gilded, mitred moulding in bands with a beaded lip, on a museum wall
 * under a spotlight, with a small placard. Returns the drawn page and where the picture goes.
 */
async function scene(
  width: number,
  box: { width: number; height: number },
  caption: string,
): Promise<{ background: Buffer; height: number; left: number; top: number }> {
  const left = Math.round((width - box.width) / 2);
  const text = await placardText(width, caption);
  const placard = { width: text.width, height: text.height };
  const { u, frame, top, placardTop, height } = paintingLayout(width, box.height, placard.height);
  const outer = {
    left: left - frame,
    top: top - frame,
    right: left + box.width + frame,
    bottom: top + box.height + frame,
  };
  const inset = (k: number) => ({
    left: outer.left + k,
    top: outer.top + k,
    right: outer.right - k,
    bottom: outer.bottom - k,
  });
  const d1 = Math.round(frame * 0.3);
  const d2 = Math.round(frame * 0.25);
  const d3 = Math.round(frame * 0.25);
  const d4 = frame - d1 - d2 - d3;
  const beads: string[] = [];
  const lip = inset(d1 + d2 + d3);
  const r = Math.max(1, d4 * 0.32);
  const step = r * 2.6;
  for (let x = lip.left + step / 2; x < lip.right; x += step) {
    beads.push(
      `<circle cx="${x.toFixed(1)}" cy="${(lip.top + d4 / 2).toFixed(1)}" r="${r.toFixed(1)}"/>`,
    );
    beads.push(
      `<circle cx="${x.toFixed(1)}" cy="${(lip.bottom - d4 / 2).toFixed(1)}" r="${r.toFixed(1)}"/>`,
    );
  }
  for (let y = lip.top + step / 2 + d4; y < lip.bottom - d4; y += step) {
    beads.push(
      `<circle cx="${(lip.left + d4 / 2).toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}"/>`,
    );
    beads.push(
      `<circle cx="${(lip.right - d4 / 2).toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}"/>`,
    );
  }
  const placardLeft = Math.round((width - placard.width) / 2);
  const [g0, g1, g2, g3, g4] = gold;
  const svg = svgDoc(
    width,
    height,
    `<defs>
      <radialGradient id="spot" cx="0.5" cy="0.2" r="0.85">
        <stop offset="0" stop-color="#6b4a52"/><stop offset="0.6" stop-color="#3f2730"/><stop offset="1" stop-color="#1f1318"/>
      </radialGradient>
      <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%"><feGaussianBlur stdDeviation="${(2.2 * u).toFixed(1)}"/></filter>
      <linearGradient id="brass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6efd9"/><stop offset="1" stop-color="#d7ccb0"/></linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#spot)"/>
    <rect x="${outer.left + 1.5 * u}" y="${outer.top + 3 * u}" width="${outer.right - outer.left}" height="${outer.bottom - outer.top}" fill="#000" opacity="0.6" filter="url(#shadow)"/>
    ${band(outer, d1, g0 ?? '', g1 ?? '', g3 ?? '')}
    ${band(inset(d1), d2, g2 ?? '', g3 ?? '', g4 ?? '')}
    ${band(inset(d1 + d2), d3, g1 ?? '', g2 ?? '', g3 ?? '')}
    ${band(lip, d4, g3 ?? '', g3 ?? '', g4 ?? '')}
    <g fill="${g1}">${beads.join('')}</g>
    <rect x="${left - 1}" y="${top - 1}" width="${box.width + 2}" height="${box.height + 2}" fill="#2a1a05"/>
    <rect x="${placardLeft + 0.6 * u}" y="${placardTop + 0.9 * u}" width="${placard.width}" height="${placard.height}" fill="#000" opacity="0.45" filter="url(#shadow)"/>
    <rect x="${placardLeft}" y="${placardTop}" width="${placard.width}" height="${placard.height}" fill="url(#brass)" stroke="#a8996f" stroke-width="${Math.max(1, 0.3 * u).toFixed(1)}"/>`,
  );
  const background = (await svgRaster(svg)).data;
  const page = { width, height };
  // Gilt shimmer: a fine grain over the frame only.
  const grain = await fractalNoise(width, height, Math.max(2, 1.5 * u), 2, 0x9117);
  await forRowSlices(width, height, (start, end) => {
    for (let y = Math.max(start, outer.top); y < Math.min(end, outer.bottom); y++) {
      for (let x = Math.max(0, outer.left); x < Math.min(width, outer.right); x++) {
        if (x >= left && x < left + box.width && y >= top && y < top + box.height) continue;
        const i = (y * width + x) * 4;
        const m = 0.88 + 0.24 * (grain[y * width + x] ?? 0.5);
        for (let c = 0; c < 3; c++)
          background[i + c] = clamp(Math.round((background[i + c] ?? 0) * m), 0, 255);
      }
    }
  });
  const centre = (r: Raster) => placardLeft + Math.round((placard.width - r.width) / 2);
  blendOver(background, page, text.title, centre(text.title), placardTop + text.padY);
  blendOver(background, page, text.medium, centre(text.medium), placardTop + text.mediumTop);
  return { background, height, left, top };
}

/** A canvas weave and a touch more colour, so the picture reads as paint. */
function oilPaint(page: Buffer, width: number): void {
  const height = page.length / 4 / width;
  for (let y = 0, i = 0; y < height; y++) {
    const row = y % 3 === 0 ? 0.035 : 0;
    for (let x = 0; x < width; x++, i += 4) {
      const weave = 1 - row - (x % 3 === 0 ? 0.035 : 0);
      const r = page[i] ?? 0;
      const g = page[i + 1] ?? 0;
      const b = page[i + 2] ?? 0;
      const base = ((r + g + b) / 3) * -0.15;
      // mean + (c - mean) * 1.15, times the weave; a Uint8 store clamps and rounds down.
      page[i] = clamp((base + r * 1.15) * weave + 0.5, 0, 255);
      page[i + 1] = clamp((base + g * 1.15) * weave + 0.5, 0, 255);
      page[i + 2] = clamp((base + b * 1.15) * weave * 0.97 + 0.5, 0, 255);
    }
  }
}

/** Painting: the picture in a gilded museum frame with a placard titled `caption` ("Untitled"). */
export async function applyPainting(
  frames: Frames,
  caption: string,
  maxWidth: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  await ensureTemplateFonts();
  const width = frames.pages > 1 ? Math.round(maxWidth * paintingAnimatedScale) : maxWidth;
  const box = paintingBox(width, frames);
  const drawn = await scene(width, box, caption);
  signal?.throwIfAborted();
  const canvas = { width, height: drawn.height };
  return framePhoto(sampleFrames(frames, budgetFrames(width * drawn.height, budget)), canvas, {
    background: drawn.background,
    box: { left: drawn.left, top: drawn.top, ...box },
    signal,
    prepare: (page) => {
      for (let i = 0; i < page.length; i += 4) {
        const t = (page[i + 3] ?? 0) / 255;
        if (t === 1) continue;
        // A transparent picture is painted on a plain primed canvas.
        page[i] = Math.round((page[i] ?? 0) * t + 236 * (1 - t));
        page[i + 1] = Math.round((page[i + 1] ?? 0) * t + 228 * (1 - t));
        page[i + 2] = Math.round((page[i + 2] ?? 0) * t + 210 * (1 - t));
        page[i + 3] = 255;
      }
      oilPaint(page, box.width);
    },
  });
}
