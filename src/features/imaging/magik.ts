import sharp from 'sharp';
import { seededRandom } from './effect-kit.js';
import { type FrameBudget, type Frames, pageOf } from './frames.js';
import { rawInput, yieldToLoop } from './raster.js';
import { poseWarp, stillPose, type WarpField } from './warp.js';

// Magik: the "liquid rescale" meme. Seam carving removes the paths of least detail through an
// image until it is much smaller, then the result is stretched back to full size, so the detail
// survives squeezed together and the plain parts melt away. Carving the pixels of every frame is
// slow in JavaScript, so this carves a small grid of source positions instead (the frame shrunk
// to at most `magikGrid.side` on its long side): the grid that survives is a map from the carved
// image back to the source, stretched to full size and drawn by the warp engine. One carve serves
// every frame, and a still's carve snapshots its way to full strength for the ease in.

export const magikGrid = {
  /** the long side of the carved grid, in cells */
  side: 192,
  /** the grid's long side as a share of the frame's: smaller frames get coarser seams */
  share: 0.375,
  /** shortest side of the grid, so tiny or thin frames still have seams to carve */
  minSide: 8,
  /** animation frames whose detail is averaged for the carve */
  sampleFrames: 8,
  /** grid cells carved between two turns of the event loop */
  sliceCells: 1 << 15,
} as const;

/** A grid of cells, each with the source point it shows and that point's detail. */
interface Grid {
  /** allocated cells per row */
  stride: number;
  width: number;
  height: number;
  /** source position of each cell, in grid units (a cell's centre at +0.5) */
  x: Float32Array;
  y: Float32Array;
  /** brightness times coverage, 0-255 */
  luma: Float32Array;
  /** a tiny fixed jitter per cell, so seams through flat areas spread out instead of piling up */
  jitter: Float32Array;
  energy: Float32Array;
}

/** A carved state: `width` x `height` cells, row by row, each the source point it shows. */
export interface CarvedGrid {
  width: number;
  height: number;
  x: Float32Array;
  y: Float32Array;
}

/** Grid size for a `width` x `height` frame: the long side `share` of it, at most `side`. */
export function magikGridSize(width: number, height: number): { width: number; height: number } {
  const long = Math.max(width, height);
  const side = Math.min(
    magikGrid.side,
    Math.max(magikGrid.minSide, Math.round(long * magikGrid.share)),
  );
  const scale = side / long;
  return {
    width: Math.max(magikGrid.minSide, Math.round(width * scale)),
    height: Math.max(magikGrid.minSide, Math.round(height * scale)),
  };
}

/** Builds the grid from `luma` (`width` x `height`, brightness times coverage). */
export function makeGrid(luma: Float32Array, width: number, height: number, seed = 0x6d61): Grid {
  const cells = width * height;
  const grid: Grid = {
    stride: width,
    width,
    height,
    x: new Float32Array(cells),
    y: new Float32Array(cells),
    luma: Float32Array.from(luma),
    jitter: new Float32Array(cells),
    energy: new Float32Array(cells),
  };
  const random = seededRandom(seed);
  for (let r = 0, i = 0; r < height; r++) {
    for (let c = 0; c < width; c++, i++) {
      grid.x[i] = c + 0.5;
      grid.y[i] = r + 0.5;
      grid.jitter[i] = random() * 0.5;
    }
  }
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) updateEnergy(grid, c, r);
  return grid;
}

/**
 * The detail of a cell: how far its brightness is from each of its four neighbours', plus its
 * jitter. (Differences across the cell would miss a line one cell thin, like a whisker.)
 */
function updateEnergy(g: Grid, c: number, r: number): void {
  const i = r * g.stride + c;
  const here = g.luma[i] ?? 0;
  const left = c > 0 ? (g.luma[i - 1] ?? 0) : here;
  const right = c < g.width - 1 ? (g.luma[i + 1] ?? 0) : here;
  const up = r > 0 ? (g.luma[i - g.stride] ?? 0) : here;
  const down = r < g.height - 1 ? (g.luma[i + g.stride] ?? 0) : here;
  g.energy[i] =
    Math.abs(here - left) +
    Math.abs(right - here) +
    Math.abs(here - up) +
    Math.abs(down - here) +
    (g.jitter[i] ?? 0);
}

/** Scratch space for one seam search, reused for every seam of a carve. */
interface SeamBuffers {
  cost: Float32Array;
  step: Int8Array;
  seam: Int32Array;
}

function seamBuffers(g: Grid): SeamBuffers {
  const cells = g.stride * g.height;
  return {
    cost: new Float32Array(cells),
    step: new Int8Array(cells),
    seam: new Int32Array(Math.max(g.stride, g.height)),
  };
}

/**
 * Finds the cheapest seam and removes it: a vertical seam (one cell per row, each next to the one
 * above) narrows the grid by a column, a horizontal one shortens it by a row. Dynamic programming
 * over the energy: each cell's cost is its energy plus the cheapest of the three cells before it.
 * Returns the number of cells visited.
 */
export function removeSeam(g: Grid, vertical: boolean, buffers: SeamBuffers): number {
  const { cost, step, seam } = buffers;
  // A seam has one cell per line: rows for a vertical seam, columns for a horizontal one.
  const lines = vertical ? g.height : g.width;
  const length = vertical ? g.width : g.height;
  const lineStep = vertical ? g.stride : 1;
  const cellStep = vertical ? 1 : g.stride;
  const { energy } = g;
  for (let c = 0; c < length; c++) cost[c * cellStep] = energy[c * cellStep] ?? 0;
  for (let l = 1; l < lines; l++) {
    const base = l * lineStep;
    const previous = base - lineStep;
    for (let c = 0; c < length; c++) {
      const p = previous + c * cellStep;
      let best = cost[p] ?? 0;
      let dir = 0;
      if (c > 0 && (cost[p - cellStep] ?? 0) < best) {
        best = cost[p - cellStep] ?? 0;
        dir = -1;
      }
      if (c < length - 1 && (cost[p + cellStep] ?? 0) < best) {
        best = cost[p + cellStep] ?? 0;
        dir = 1;
      }
      const i = base + c * cellStep;
      cost[i] = (energy[i] ?? 0) + best;
      step[i] = dir;
    }
  }
  // The cheapest end, then back up the steps.
  const last = (lines - 1) * lineStep;
  let end = 0;
  for (let c = 1; c < length; c++) {
    if ((cost[last + c * cellStep] ?? 0) < (cost[last + end * cellStep] ?? 0)) end = c;
  }
  seam[lines - 1] = end;
  for (let l = lines - 1; l > 0; l--) {
    const c = seam[l] ?? 0;
    seam[l - 1] = c + (step[l * lineStep + c * cellStep] ?? 0);
  }
  // Close each line over its seam cell.
  const arrays = [g.x, g.y, g.luma, g.jitter, g.energy];
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    for (let c = seam[l] ?? 0; c < length - 1; c++) {
      const to = base + c * cellStep;
      const from = to + cellStep;
      for (const array of arrays) array[to] = array[from] ?? 0;
    }
  }
  if (vertical) g.width--;
  else g.height--;
  // Only cells next to the seam have new neighbours.
  for (let l = 0; l < lines; l++) {
    const s = seam[l] ?? 0;
    for (let c = Math.max(0, s - 2); c <= Math.min(length - 2, s + 1); c++) {
      if (vertical) updateEnergy(g, c, l);
      else updateEnergy(g, l, c);
    }
  }
  return lines * length;
}

function snapshot(g: Grid): CarvedGrid {
  const cells = g.width * g.height;
  const out: CarvedGrid = {
    width: g.width,
    height: g.height,
    x: new Float32Array(cells),
    y: new Float32Array(cells),
  };
  for (let r = 0; r < g.height; r++) {
    const from = r * g.stride;
    out.x.set(g.x.subarray(from, from + g.width), r * g.width);
    out.y.set(g.y.subarray(from, from + g.width), r * g.width);
  }
  return out;
}

/**
 * Carves `g` down by `fraction` of each side, removing vertical and horizontal seams in turn so
 * both sides shrink together, and returns its state at each of `amounts` (0-1 of the way). A turn
 * of the event loop is taken every `magikGrid.sliceCells` cells.
 */
export async function carveGrid(
  g: Grid,
  fraction: number,
  amounts: readonly number[],
  signal: AbortSignal | undefined,
): Promise<Map<number, CarvedGrid>> {
  const columns = Math.min(g.width - 2, Math.round(g.width * fraction));
  const rows = Math.min(g.height - 2, Math.round(g.height * fraction));
  const total = Math.max(0, columns) + Math.max(0, rows);
  const wanted = [...new Set(amounts)].sort((a, b) => a - b);
  const states = new Map<number, CarvedGrid>();
  const buffers = seamBuffers(g);
  let removedColumns = 0;
  let removedRows = 0;
  let cells = 0;
  for (const amount of wanted) {
    const target = Math.round(total * Math.min(1, Math.max(0, amount)));
    while (removedColumns + removedRows < target) {
      // Keep both sides at the same share of their seams.
      const vertical = rows <= 0 || (columns > 0 && removedColumns * rows <= removedRows * columns);
      cells += removeSeam(g, vertical, buffers);
      if (vertical) removedColumns++;
      else removedRows++;
      if (cells >= magikGrid.sliceCells) {
        cells = 0;
        await yieldToLoop();
        signal?.throwIfAborted();
      }
    }
    states.set(amount, snapshot(g));
  }
  return states;
}

/**
 * The warp field of a carved grid stretched over a `width` x `height` frame: each output pixel
 * shows the source point bilinearly interpolated between the cells around it, in frame pixels.
 */
export function carvedField(
  carved: CarvedGrid,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number,
): WarpField {
  const gw = carved.width;
  const gh = carved.height;
  // Per column: the cell to its left and the weight of the one to its right (rows likewise).
  const column = new Int32Array(width);
  const columnWeight = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const g = Math.min(gw - 1, Math.max(0, ((x + 0.5) * gw) / width - 0.5));
    const c = Math.min(gw - 2, Math.floor(g));
    column[x] = Math.max(0, c);
    columnWeight[x] = gw > 1 ? g - Math.max(0, c) : 0;
  }
  return (xy, from, to) => {
    for (let y = from, m = from * width * 2; y < to; y++) {
      const g = Math.min(gh - 1, Math.max(0, ((y + 0.5) * gh) / height - 0.5));
      const r0 = Math.max(0, Math.min(gh - 2, Math.floor(g)));
      const fy = gh > 1 ? g - r0 : 0;
      const r1 = Math.min(gh - 1, r0 + 1);
      const row0 = r0 * gw;
      const row1 = r1 * gw;
      for (let x = 0; x < width; x++, m += 2) {
        const c0 = column[x] ?? 0;
        const c1 = Math.min(gw - 1, c0 + 1);
        const fx = columnWeight[x] ?? 0;
        const top = (carved.x[row0 + c0] ?? 0) * (1 - fx) + (carved.x[row0 + c1] ?? 0) * fx;
        const bottom = (carved.x[row1 + c0] ?? 0) * (1 - fx) + (carved.x[row1 + c1] ?? 0) * fx;
        const left = (carved.y[row0 + c0] ?? 0) * (1 - fy) + (carved.y[row1 + c0] ?? 0) * fy;
        const right = (carved.y[row0 + c1] ?? 0) * (1 - fy) + (carved.y[row1 + c1] ?? 0) * fy;
        xy[m] = (top * (1 - fy) + bottom * fy) * scaleX;
        xy[m + 1] = (left * (1 - fx) + right * fx) * scaleY;
      }
    }
  };
}

/** Brightness times coverage of a frame shrunk to the grid, averaged over up to `sampleFrames`. */
async function gridLuma(
  frames: Frames,
  width: number,
  height: number,
  signal: AbortSignal | undefined,
): Promise<Float32Array> {
  const count = Math.min(frames.pages, magikGrid.sampleFrames);
  const luma = new Float32Array(width * height);
  for (let k = 0; k < count; k++) {
    const page = Math.floor((k * frames.pages) / count);
    const small = await sharp(pageOf(frames, page), rawInput(frames.width, frames.pageHeight))
      .resize(width, height, { fit: 'fill' })
      .raw()
      .toBuffer();
    signal?.throwIfAborted();
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      const y = 0.299 * (small[p] ?? 0) + 0.587 * (small[p + 1] ?? 0) + 0.114 * (small[p + 2] ?? 0);
      luma[i] = (luma[i] ?? 0) + (y * (small[p + 3] ?? 0)) / 255 / count;
    }
  }
  return luma;
}

/**
 * The share of each side carved away at a strength of 1-10: about half at the default of 5 (the
 * classic magik), three quarters at 10. More turns the seams into blocky steps.
 */
export const magikFraction = (strength: number) =>
  0.75 * (Math.min(10, Math.max(1, strength)) / 10) ** 0.6;

/**
 * Magik: the frame carved down by `magikFraction(strength)` of each side and stretched back. A
 * still eases in and out of it like the other warps; an animation gets the same carve on every
 * frame (its seams found in the average detail of a few frames), so it melts without flickering.
 */
export async function magik(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
  budget?: FrameBudget,
): Promise<Frames> {
  const size = magikGridSize(frames.width, frames.pageHeight);
  const luma = await gridLuma(frames, size.width, size.height, signal);
  const amounts = frames.pages > 1 ? [1] : stillPose(frames, budget).map((frame) => frame.amount);
  const grid = makeGrid(luma, size.width, size.height);
  await yieldToLoop();
  signal?.throwIfAborted();
  const states = await carveGrid(
    grid,
    magikFraction(strength),
    amounts.filter((amount) => amount > 0),
    signal,
  );
  const scaleX = frames.width / size.width;
  const scaleY = frames.pageHeight / size.height;
  return poseWarp(
    frames,
    (amount) => {
      const carved = states.get(amount);
      if (!carved) throw new Error(`no carve for ${amount}`);
      return carvedField(carved, frames.width, frames.pageHeight, scaleX, scaleY);
    },
    {},
    signal,
    budget,
  );
}
