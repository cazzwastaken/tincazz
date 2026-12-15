import type { DecodeOptions } from '../decode.js';
import { captionFontFile } from '../fonts.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  sampleFrames,
} from '../frames.js';
import { blendOver, forRowSlices, type Raster, yieldToLoop } from '../raster.js';
import {
  clamp,
  contrast,
  ensureTemplateFonts,
  fractalNoise,
  framePhoto,
  hashSeed,
  label,
  photoBox,
  photoDecode,
  svgDoc,
  svgFonts,
  svgRaster,
  tone,
  valueNoise,
} from './draw.js';
import {
  displayFont,
  displayMarkup,
  fitName,
  hexRgb,
  inked,
  oneLine,
  tornEdge,
  wearInk,
} from './paper.js';

const ink = '#3b2212';
const paper = hexRgb('#ead6a8');

/** Width of the photo on a poster `posterWidth` wide. */
export function wantedPhotoWidth(posterWidth: number): number {
  return Math.round(posterWidth * 0.64);
}

/** An animated source makes a poster this share of the rung's width. */
export const wantedAnimatedScale = 0.7;

/**
 * Decodes at twice the photo's width (`photoDecode`) with no decode budget: the photo is
 * cover-cropped into a box of a clamped shape, so the poster's size never follows the source's
 * height. The decode keeps the frames the animated poster can encode: its exact size, with the
 * name measured.
 */
export function wantedDecode(
  name: string,
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
): DecodeOptions {
  return photoDecode(
    wantedPhotoWidth(maxWidth),
    maxWidth,
    async (width, pageHeight) => {
      const poster = Math.round(maxWidth * wantedAnimatedScale);
      const box = photoBox({ width, pageHeight }, wantedPhotoWidth(poster), 0.8, 1.2);
      const nameRaster = await wantedName(name, poster);
      return poster * wantedLayout(poster, box.height, nameRaster?.height ?? 0).height;
    },
    budget,
    signal,
  );
}

/** The name block of a poster `width` wide (none for an empty name). */
async function wantedName(name: string, width: number): Promise<Raster | undefined> {
  if (!name) return undefined;
  await ensureTemplateFonts();
  return fitName(
    name.toUpperCase(),
    { font: displayFont, fontfile: captionFontFile, color: ink, markup: displayMarkup },
    { size: wantedNameSize(width), width: width - 2 * Math.round(7.5 * (width / 100)) },
  );
}

/** The bounty a user ID is worth: stable per user, $100 to $10,000,000 in two figures. */
export function defaultBounty(userId: string): number {
  const r = hashSeed(`wanted:${userId}`) / 2 ** 32;
  const raw = 10 ** (2 + r * 5);
  const step = 10 ** Math.max(0, Math.floor(Math.log10(raw)) - 1);
  return Math.round(raw / step) * step;
}

/** `$1,250,000`. */
export function formatBounty(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

const amountPattern = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([kmb])?$/i;
const multipliers: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };

/**
 * The reward line: an amount someone typed (`5000`, `$2.5m`, `1,000`) as dollars, other text as
 * given, and with nothing typed the bounty of `seedId`. Takes sanitised text.
 */
export function rewardText(input: string, seedId: string): string {
  const text = input.trim();
  if (!text) return formatBounty(defaultBounty(seedId));
  const match = amountPattern.exec(text);
  if (match) {
    const whole = (match[1] ?? '0').replace(/,/g, '');
    const value =
      Number(`${whole}.${match[2] ?? '0'}`) * (multipliers[match[3]?.toLowerCase() ?? ''] ?? 1);
    if (Number.isFinite(value) && value < 1e15) return formatBounty(value);
  }
  return text;
}

/** The name's font size on a poster `width` wide; a long name wraps under it (`fitName`). */
export function wantedNameSize(width: number): number {
  return Math.round(8.5 * (width / 100));
}

/**
 * Vertical layout of a poster `width` wide around a photo `photoHeight` tall, with a name block
 * `nameHeight` tall (0 for none), in px.
 */
export function wantedLayout(width: number, photoHeight: number, nameHeight: number) {
  const hasName = nameHeight > 0;
  const u = width / 100;
  const pad = Math.round(7.5 * u);
  const title = { top: pad, height: Math.round(19 * u) };
  const rule = { top: title.top + title.height + Math.round(2.4 * u), height: Math.round(2.2 * u) };
  const sub = { top: rule.top + rule.height + Math.round(2.6 * u), height: Math.round(5.6 * u) };
  const frame = Math.max(2, Math.round(1.3 * u));
  const photo = {
    top: sub.top + sub.height + Math.round(4.2 * u) + frame * 2,
    height: photoHeight,
  };
  const name = {
    top: photo.top + photo.height + frame * 2 + Math.round(4 * u),
    height: hasName ? Math.max(wantedNameSize(width), nameHeight) : 0,
  };
  const rewardLabel = {
    top: name.top + name.height + Math.round((hasName ? 2.5 : 0) * u),
    height: Math.round(4.2 * u),
  };
  const reward = {
    top: rewardLabel.top + rewardLabel.height + Math.round(2 * u),
    height: Math.round(10 * u),
  };
  return {
    pad,
    title,
    rule,
    sub,
    frame,
    photo,
    name,
    rewardLabel,
    reward,
    height: reward.top + reward.height + pad + Math.round(u),
  };
}

/** A five-point star as an SVG polygon. */
function star(cx: number, cy: number, r: number): string {
  const points: string[] = [];
  for (let k = 0; k < 10; k++) {
    const radius = k % 2 === 0 ? r : r * 0.42;
    const angle = -Math.PI / 2 + (k * Math.PI) / 5;
    points.push(
      `${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`,
    );
  }
  return `<polygon points="${points.join(' ')}"/>`;
}

/** The aged paper: blotches, grain, a fold, burnt edges and a torn outline (transparent outside). */
async function parchment(width: number, height: number): Promise<Buffer> {
  const out = Buffer.alloc(width * height * 4);
  const blotch = await fractalNoise(width, height, Math.max(8, width / 4), 4, 0x9a9e);
  await yieldToLoop();
  const grain = valueNoise(width, height, 1.5, 0x6a1);
  const depth = Math.max(3, Math.round(width * 0.022));
  const top = tornEdge(width, depth, 11);
  const bottom = tornEdge(width, depth, 12);
  const left = tornEdge(height, depth, 13);
  const right = tornEdge(height, depth, 14);
  const burn = Math.max(6, width * 0.1);
  const foldX = Math.round(width * 0.5);
  const foldY = Math.round(height * 0.47);
  await forRowSlices(width, height, (start, end) => {
    for (let y = start; y < end; y++) {
      for (let x = 0; x < width; x++) {
        const d = Math.min(
          x - (left[y] ?? 0),
          width - 1 - x - (right[y] ?? 0),
          y - (top[x] ?? 0),
          height - 1 - y - (bottom[x] ?? 0),
        );
        if (d < 0) continue;
        const i = (y * width + x) * 4;
        const b = blotch[y * width + x] ?? 0.5;
        const g = grain[y * width + x] ?? 0.5;
        // Darker, browner towards the burnt edge; mottled all over.
        const edge = clamp(d / burn, 0, 1);
        let shade = (0.8 + 0.3 * b) * (0.52 + 0.48 * Math.sqrt(edge)) + (g - 0.5) * 0.07;
        // A fold: a dark line with a lighter ridge beside it, and a soft shadow on one side.
        if (x === foldX || y === foldY) shade *= 0.86;
        else if (x === foldX + 1 || y === foldY + 1) shade *= 1.06;
        else if (x > foldX && x < foldX + width * 0.04) shade *= 0.97;
        const warm = 1 - edge;
        out[i] = clamp(Math.round(paper[0] * shade), 0, 255);
        out[i + 1] = clamp(Math.round(paper[1] * shade * (1 - 0.1 * warm)), 0, 255);
        out[i + 2] = clamp(Math.round(paper[2] * shade * (1 - 0.3 * warm)), 0, 255);
        // One pixel of soft edge, then fully opaque.
        out[i + 3] = d < 1 ? 160 : 255;
      }
    }
  });
  return out;
}

/**
 * Wanted: the photo (sepia, framed) on an aged, torn parchment poster under "WANTED" and "DEAD OR
 * ALIVE", with an optional name and a reward line. `name` and `reward` are sanitised and resolved
 * by the caller (see {@link rewardText}). An animation animates the photo; the poster stays put.
 */
export async function applyWanted(
  frames: Frames,
  options: { name: string; reward: string },
  maxWidth: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  await ensureTemplateFonts();
  // An animated poster is drawn smaller, so more of its frames fit the encode budget.
  const width = frames.pages > 1 ? Math.round(maxWidth * wantedAnimatedScale) : maxWidth;
  const box = photoBox(frames, wantedPhotoWidth(width), 0.8, 1.2);
  const inner = width - 2 * Math.round(7.5 * (width / 100));
  const nameRaster = await wantedName(options.name, width);
  const layout = wantedLayout(width, box.height, nameRaster?.height ?? 0);
  const height = layout.height;
  const canvas = { width, height };
  const u = width / 100;
  const background = await parchment(width, height);
  const wear = await fractalNoise(width, height, Math.max(2, u * 1.2), 2, 0x1a4);
  const draw = (raster: Raster, left: number, top: number, strength = 0.22) =>
    blendOver(background, canvas, wearInk(raster, wear, width, left, top, strength), left, top);
  signal?.throwIfAborted();

  const title = inked(
    await label(
      'WANTED',
      { family: svgFonts.display, weight: 900, fill: '#000' },
      {
        width: Math.round(inner * 0.98),
        height: layout.title.height,
      },
      'stretch',
    ),
    ink,
  );
  draw(title, Math.round((width - title.width) / 2), layout.title.top, 0.16);

  const sub = inked(
    await label(
      'DEAD OR ALIVE',
      { family: svgFonts.display, weight: 900, fill: '#000', spacingEm: 0.12 },
      {
        width: Math.round(inner * 0.62),
        height: layout.sub.height,
      },
    ),
    ink,
  );
  const subLeft = Math.round((width - sub.width) / 2);
  draw(sub, subLeft, layout.sub.top + Math.round((layout.sub.height - sub.height) / 2));

  // Rules, stars, the photo frame and the nails, all in the same ink.
  const r = layout.rule;
  const f = layout.frame;
  const photoLeft = Math.round((width - box.width) / 2);
  const starR = layout.sub.height * 0.42;
  const starY = layout.sub.top + layout.sub.height / 2;
  const nail = (cx: number, cy: number) =>
    `<circle cx="${cx}" cy="${cy}" r="${(1.5 * u).toFixed(1)}" fill="#2b2b2b"/><circle cx="${(cx - 0.4 * u).toFixed(1)}" cy="${(cy - 0.4 * u).toFixed(1)}" r="${(0.6 * u).toFixed(1)}" fill="#9a9a9a"/><circle cx="${cx}" cy="${(cy + 1.8 * u).toFixed(1)}" r="${(1.6 * u).toFixed(1)}" fill="#4a2a10" opacity="0.25"/>`;
  const decor = await svgRaster(
    svgDoc(
      width,
      height,
      `<g fill="${ink}">
        <rect x="${layout.pad}" y="${r.top}" width="${inner}" height="${Math.max(1, Math.round(r.height * 0.55))}"/>
        <rect x="${layout.pad}" y="${r.top + r.height - Math.max(1, Math.round(r.height * 0.18))}" width="${inner}" height="${Math.max(1, Math.round(r.height * 0.18))}"/>
        ${star(subLeft - starR * 2.2, starY, starR)}
        ${star(subLeft + sub.width + starR * 2.2, starY, starR)}
      </g>
      <rect x="${photoLeft - f * 1.5}" y="${layout.photo.top - f * 1.5}" width="${box.width + f * 3}" height="${box.height + f * 3}" fill="none" stroke="${ink}" stroke-width="${f}"/>
      <rect x="${photoLeft - f * 3}" y="${layout.photo.top - f * 3}" width="${box.width + f * 6}" height="${box.height + f * 6}" fill="none" stroke="${ink}" stroke-width="${Math.max(1, f * 0.35)}"/>
      ${nail(4.5 * u, 4.2 * u)}${nail(width - 4.5 * u, 4.2 * u)}${nail(4.5 * u, height - 5 * u)}${nail(width - 4.5 * u, height - 5 * u)}`,
    ),
  );
  blendOver(background, canvas, wearInk(decor, wear, width, 0, 0, 0.25), 0, 0);
  signal?.throwIfAborted();

  if (nameRaster) {
    draw(
      nameRaster,
      Math.round((width - nameRaster.width) / 2),
      layout.name.top + Math.round((layout.name.height - nameRaster.height) / 2),
    );
  }
  const rewardLabel = inked(
    await label(
      'REWARD',
      { family: svgFonts.display, weight: 900, fill: '#000', spacingEm: 0.3 },
      {
        width: inner,
        height: layout.rewardLabel.height,
      },
    ),
    ink,
  );
  draw(rewardLabel, Math.round((width - rewardLabel.width) / 2), layout.rewardLabel.top);
  const reward = await oneLine(options.reward.toUpperCase(), {
    font: displayFont(Math.round(layout.reward.height * 1.15)),
    fontfile: captionFontFile,
    markup: displayMarkup,
    color: ink,
    maxWidth: inner,
  });
  draw(
    reward,
    Math.round((width - reward.width) / 2),
    layout.reward.top + Math.round((layout.reward.height - reward.height) / 2),
  );
  signal?.throwIfAborted();

  // The photo picks up the paper's mottling, so it looks printed on it.
  const shade = await fractalNoise(box.width, box.height, Math.max(6, box.width / 3), 3, 0x51a);
  const photoTop = layout.photo.top;
  return framePhoto(sampleFrames(frames, budgetFrames(width * height, budget)), canvas, {
    background,
    box: { left: photoLeft, top: photoTop, ...box },
    signal,
    prepare: (page) => {
      tone(page, 0.88, 0.9);
      // Old print: more contrast and a darker middle, so the sepia photo is not washed out.
      contrast(page, 1.35, 0.92);
      for (let i = 0, p = 0; i < page.length; i += 4, p++) {
        const a = (page[i + 3] ?? 0) / 255;
        const m = 0.9 + 0.14 * (shade[p] ?? 0.5);
        // Transparent parts show the paper.
        page[i] = clamp(Math.round(((page[i] ?? 0) * a + paper[0] * (1 - a)) * m), 0, 255);
        page[i + 1] = clamp(Math.round(((page[i + 1] ?? 0) * a + paper[1] * (1 - a)) * m), 0, 255);
        page[i + 2] = clamp(
          Math.round(((page[i + 2] ?? 0) * a + paper[2] * (1 - a)) * m * 0.96),
          0,
          255,
        );
        page[i + 3] = 255;
      }
    },
  });
}
