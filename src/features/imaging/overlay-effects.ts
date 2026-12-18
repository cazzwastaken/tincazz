import { fileURLToPath } from 'node:url';
import sharp, { type OverlayOptions } from 'sharp';
import { spreadDelay } from './effect-kit.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  pageOf,
  samplePlan,
} from './frames.js';
import { type Raster, rawInput, renderPages, takeTurn } from './raster.js';

// Overlay effects: a found animation on transparency (a sprite sheet in `assets/effects/`, CC0)
// played over the image, like a green screen clip in a video editor. Each effect is a declarative
// `OverlayScene`; the sheet is decoded once and cut into frames as they are drawn. All the drawing
// is sharp's (composite, resize), so no per-pixel JavaScript holds the event loop.

/** An animation drawn on transparency: `frames` cells of a `columns` x `rows` grid, row by row. */
export interface OverlaySheet {
  /** the file in `assets/effects/` */
  file: string;
  columns: number;
  rows: number;
  frames: number;
  /** the cells in the order they play, when not 0, 1, 2... (each cell index below `frames`) */
  order?: readonly number[];
}

/**
 * How an overlay plays. The scene is an intro of a few frames over the image (the sheet played
 * through once, sampled to the frames it gets) and the image itself: a still holds its clean frame
 * for `holdMs` before the intro, an animation plays on after it (`playOverlay`). Positions in the
 * intro (`q`) run from 0 at its first frame towards 1 at the image.
 */
export interface OverlayScene {
  sheet: OverlaySheet;
  /** the sheet's side, in lengths of the page's longer side, centred on the page */
  cover: number;
  /** the intro's length, whatever its frame count */
  introMs: number;
  /** the intro's frames when the budget allows */
  introFrames: number;
  /** how long a still holds the clean image (its first frame, before the intro) */
  holdMs: number;
  /** the image is opaque black under the overlay until this point (a reveal), if set */
  revealAt?: number;
  /** a flash of `colour` over everything: up from `start` to `alpha` at `peak`, held, gone by `end` */
  flash?: {
    start: number;
    peak: number;
    hold: number;
    end: number;
    alpha: number;
    colour: { r: number; g: number; b: number };
  };
}

const explosionSheet: OverlaySheet = {
  file: 'explosion.png',
  columns: 4,
  rows: 4,
  frames: 16,
  // The sheet opens on a wide glow, then a spark: played spark first, the fire grows without a dip.
  order: [1, 0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
};

/**
 * `boom`: a fireball on black that whites the frame out, the picture appearing under the flash as
 * the fire burns down to smoke. The reveal's timing follows the classic "explosion transition"
 * meme: about a second and a half of fire, then the picture.
 */
export const boomScene: OverlayScene = {
  sheet: explosionSheet,
  cover: 1.5,
  introMs: 1500,
  introFrames: 12,
  holdMs: 2500,
  revealAt: 0.2,
  // Up from nothing on the frame that reveals the picture: a flash over the black would be grey.
  flash: {
    start: 0.18,
    peak: 0.2,
    hold: 0.3,
    end: 0.55,
    alpha: 0.9,
    colour: { r: 255, g: 246, b: 228 },
  },
};

/** The flash's opacity at intro position `q` (0 without a flash). */
export function flashAlpha(scene: OverlayScene, q: number): number {
  const flash = scene.flash;
  if (!flash || q <= flash.start || q >= flash.end) return 0;
  if (q < flash.peak) return (flash.alpha * (q - flash.start)) / (flash.peak - flash.start);
  if (q <= flash.hold) return flash.alpha;
  return (flash.alpha * (flash.end - q)) / (flash.end - flash.hold);
}

/** The sheet cell shown at intro position `q`: the sheet plays through once over the intro. */
export function sheetFrame(sheet: OverlaySheet, q: number): number {
  const step = Math.max(0, Math.min(sheet.frames - 1, Math.floor(q * sheet.frames)));
  return sheet.order?.[step] ?? step;
}

/**
 * Intro frames for an output of at most `fit` frames: a still keeps one frame for the clean image,
 * an animation keeps at least half of them for its own frames. None when nothing else would fit.
 */
export function overlayIntroFrames(scene: OverlayScene, fit: number, animated: boolean): number {
  const room = animated ? Math.floor(fit / 2) : fit - 1;
  return Math.max(0, Math.min(scene.introFrames, room));
}

/** The source frames an animation keeps under `scene` in an output of at most `fit` frames. */
export function overlaySourceFrames(scene: OverlayScene, fit: number): number {
  return Math.max(1, fit - overlayIntroFrames(scene, fit, true));
}

const sheetUrl = (file: string) =>
  fileURLToPath(new URL(`../../../assets/effects/${file}`, import.meta.url));
const decodedSheets = new Map<string, Promise<Raster>>();

/** The sheet decoded to raw RGBA, read once (a failed read is tried again next time). */
function decodeSheet(sheet: OverlaySheet): Promise<Raster> {
  let decoded = decodedSheets.get(sheet.file);
  if (!decoded) {
    decoded = sharp(sheetUrl(sheet.file))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
      .then(({ data, info }) => ({ data, width: info.width, height: info.height }));
    decoded.catch(() => decodedSheets.delete(sheet.file));
    decodedSheets.set(sheet.file, decoded);
  }
  return decoded;
}

/**
 * Sheet frame `index` scaled to `scene.cover` of the page's longer side and centred on a `width` x
 * `height` page, cropped to it (raw RGBA, the page's size).
 */
async function overlayLayer(
  scene: OverlayScene,
  index: number,
  width: number,
  height: number,
): Promise<Buffer> {
  const sheet = await decodeSheet(scene.sheet);
  const cellWidth = Math.floor(sheet.width / scene.sheet.columns);
  const cellHeight = Math.floor(sheet.height / scene.sheet.rows);
  const side = Math.max(width, height, Math.round(scene.cover * Math.max(width, height)));
  return sharp(sheet.data, rawInput(sheet.width, sheet.height))
    .extract({
      left: (index % scene.sheet.columns) * cellWidth,
      top: Math.floor(index / scene.sheet.columns) * cellHeight,
      width: cellWidth,
      height: cellHeight,
    })
    .resize(side, side, { fit: 'fill' })
    .extract({
      left: Math.floor((side - width) / 2),
      top: Math.floor((side - height) / 2),
      width,
      height,
    })
    .raw()
    .toBuffer();
}

/** One intro frame at position `q` over `page` (the source's first page). */
async function introFrame(
  scene: OverlayScene,
  page: Buffer,
  width: number,
  height: number,
  q: number,
): Promise<Buffer> {
  const hidden = scene.revealAt !== undefined && q < scene.revealAt;
  const base = hidden ? Buffer.alloc(page.length, Uint8Array.of(0, 0, 0, 255)) : page;
  const layers: OverlayOptions[] = [
    {
      input: await overlayLayer(scene, sheetFrame(scene.sheet, q), width, height),
      raw: { width, height, channels: 4 },
    },
  ];
  const flash = flashAlpha(scene, q);
  if (flash > 0 && scene.flash) {
    layers.push({
      input: {
        create: { width, height, channels: 4, background: { ...scene.flash.colour, alpha: flash } },
      },
    });
  }
  return sharp(base, rawInput(width, height)).composite(layers).raw().toBuffer();
}

/**
 * Plays `scene` over `frames`. A still shows its clean image for `holdMs`, then the intro, looping
 * forever: the clean frame comes first because thinning a strip (`halveFrames`, `sampleFrames`)
 * keeps the first page of each group, so a last one could be dropped and leave the GIF on the fire,
 * and Discord shows the first frame when GIFs do not play. An animation plays the intro, then its
 * own frames sampled to what is left of the budget, with their delays and its loop count (a GIF
 * that plays once ends on its own last frame). The output never has more frames than `budget`
 * allows for the page.
 */
export async function playOverlay(
  frames: Frames,
  scene: OverlayScene,
  signal: AbortSignal | undefined,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  const { width, pageHeight } = frames;
  const animated = frames.pages > 1;
  const fit = budgetFrames(width * pageHeight, budget);
  const intro = overlayIntroFrames(scene, fit, animated);
  const plan = animated
    ? samplePlan(frames, Math.min(frames.pages, fit - intro))
    : { source: [0], delay: [scene.holdMs] };
  // Where the intro sits in the output: after a still's hold, before an animation's own frames.
  const introStart = animated ? 0 : plan.source.length;
  const count = intro + plan.source.length;
  const data = await renderPages(frames, count, signal, async (index) => {
    const k = index - introStart;
    if (k < 0 || k >= intro) {
      // A source page: a still's hold, or the animation's (`k - intro` of the plan).
      return Buffer.from(pageOf(frames, plan.source[k < 0 ? index : k - intro] ?? 0));
    }
    await takeTurn();
    signal?.throwIfAborted();
    return introFrame(scene, pageOf(frames, 0), width, pageHeight, k / intro);
  });
  const introDelay = spreadDelay(scene.introMs, intro);
  return {
    ...frames,
    data,
    pages: count,
    delay: animated ? [...introDelay, ...plan.delay] : [...plan.delay, ...introDelay],
    loop: animated ? frames.loop : 0,
  };
}

/** Plays the explosion reveal (`boomScene`) over the image. */
export function boom(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  return playOverlay(frames, boomScene, signal, budget);
}
