import { seededRandom } from './effect-kit.js';
import type { FrameBudget, Frames } from './frames.js';
import { motionWarp, poseWarp, type WarpField, type WarpLook } from './warp.js';

/** The look of the warps that only move pixels (ripple also lights them). */
const plain: WarpLook = {};

// The classic per-pixel warps, as inverse maps for the warp engine (`warp.ts`). Each field is a
// pure function of the frame size and its amount (and phase, for the moving ones), so a pose warp
// on a GIF computes its one map once for every frame. Amounts are continuous (0 is the identity);
// the effects map the player's whole-number strength onto them.

/** Points of a lens profile in a lookup table, between its middle (0) and rim (1). */
const lensSteps = 1024;

/**
 * A lens of a frame: an ellipse centred on it, `reach` times the one inscribed in it (√2 passes
 * through the corners). `radial` maps a point's distance from the centre (0 there, 1 on the
 * ellipse) to the distance its source point has, along the same ray, turned by `turn` radians;
 * points outside the ellipse show themselves. Both are tabulated once (`lensSteps` points, read
 * with linear interpolation), so a pixel costs a square root, not the profile's powers and sines.
 */
function lensField(
  width: number,
  height: number,
  radial: (t: number) => number,
  turn: (t: number) => number = () => 0,
  reach = 1,
): WarpField {
  const cx = width / 2;
  const cy = height / 2;
  const rx = Math.max(0.5, (width / 2) * reach);
  const ry = Math.max(0.5, (height / 2) * reach);
  // One spare entry past the rim, so reading the table never needs a bounds check.
  const distance = new Float64Array(lensSteps + 2);
  const cos = new Float64Array(lensSteps + 2);
  const sin = new Float64Array(lensSteps + 2);
  for (let j = 0; j < lensSteps + 2; j++) {
    // The middle itself can be a limit (implode is 0 / 0 there): read it just off centre.
    const t = Math.min(1, Math.max(1e-6, j / lensSteps));
    const angle = turn(t);
    distance[j] = radial(t);
    cos[j] = Math.cos(angle);
    sin[j] = Math.sin(angle);
  }
  return (xy, from, to) => {
    for (let y = from, m = from * width * 2; y < to; y++) {
      const dy = (y + 0.5 - cy) / ry;
      for (let x = 0; x < width; x++, m += 2) {
        const dx = (x + 0.5 - cx) / rx;
        const t = Math.sqrt(dx * dx + dy * dy);
        if (t >= 1 || t === 0) {
          xy[m] = x + 0.5;
          xy[m + 1] = y + 0.5;
          continue;
        }
        const f = t * lensSteps;
        const j = Math.floor(f);
        const w = f - j;
        const d0 = distance[j] ?? 0;
        const c0 = cos[j] ?? 1;
        const s0 = sin[j] ?? 0;
        const scale = (d0 + ((distance[j + 1] ?? 0) - d0) * w) / t;
        const c = (c0 + ((cos[j + 1] ?? 1) - c0) * w) * scale;
        const s = (s0 + ((sin[j + 1] ?? 0) - s0) * w) * scale;
        xy[m] = cx + (dx * c - dy * s) * rx;
        xy[m + 1] = cy + (dx * s + dy * c) * ry;
      }
    }
  };
}

/**
 * Swirl: each point inside the inscribed ellipse turns about the centre by `angle` radians times
 * (1 - t)², t its distance from the centre (ImageMagick's swirl): the middle turns the most, the
 * rim not at all.
 */
export function swirlField(width: number, height: number, angle: number): WarpField {
  return lensField(
    width,
    height,
    (t) => t,
    (t) => angle * (1 - t) * (1 - t),
  );
}

/**
 * Bulge: a fisheye dome over the whole frame (a lens through its corners), each point showing the
 * one at t (1 - amount (1 - t²)²): the middle is magnified `1 / (1 - amount)` times (amount below
 * 1), the edges curve outwards and the corners stay put.
 */
export function bulgeField(width: number, height: number, amount: number): WarpField {
  return lensField(
    width,
    height,
    (t) => {
      const u = 1 - t * t;
      return t * (1 - amount * u * u);
    },
    undefined,
    Math.SQRT2,
  );
}

/**
 * Implode: ImageMagick's implode, each point inside the inscribed ellipse showing the point at
 * t / sin(πt/2)^amount, further out: the middle is sucked in, as into a drain. An amount up to 1
 * never reaches outside the ellipse.
 */
export function implodeField(width: number, height: number, amount: number): WarpField {
  return lensField(width, height, (t) => t / Math.sin((Math.PI * t) / 2) ** amount);
}

/** Explode's shards: how many, and how far each one's push and twist may differ. */
export const explodeShards = { count: 11, seed: 0x6578, minPush: 0.5, twist: 0.1 } as const;

/** Bins of explode's table from angle to shard. */
const shardBins = 2048;

/**
 * Explode: the picture shatters into shards that blow out from a flash in the middle. Each output
 * point inside a lens through the corners (like bulge's) shows the point at t (1 - push (1 - t²))
 * along its ray, `push` = `amount` times its shard's share: the middle is magnified at most
 * 1 / (1 - amount) times (finite, so it keeps its detail) and the push reaches the corners. Shards
 * are wedges of the frame around its centre, each pushed and twisted a little differently, so
 * their edges break apart; the field's light draws the cracks between them dark, shades each
 * shard a little and flashes the middle white.
 */
export function explodeField(width: number, height: number, amount: number): WarpField {
  const cx = width / 2;
  const cy = height / 2;
  const rx = Math.max(0.5, (width / 2) * Math.SQRT2);
  const ry = Math.max(0.5, (height / 2) * Math.SQRT2);
  const { count, seed, minPush, twist } = explodeShards;
  // Shard edges: evenly spread angles, each moved up to a third of the way to its neighbours.
  const random = seededRandom(seed);
  const edges = Array.from(
    { length: count },
    (_, k) => ((k + (random() - 0.5) * 0.66) / count) * 2 * Math.PI - Math.PI,
  );
  const push = Float64Array.from({ length: count }, () => minPush + (1 - minPush) * random());
  const turn = Float64Array.from({ length: count }, () => (random() * 2 - 1) * twist);
  const shade = Float64Array.from({ length: count }, () => random() * 2 - 1);
  // Shard k runs from edge k to edge k + 1 (the last wraps round).
  const shard = new Uint8Array(shardBins);
  for (let bin = 0; bin < shardBins; bin++) {
    const angle = ((bin + 0.5) / shardBins) * 2 * Math.PI - Math.PI;
    let k = count - 1;
    for (let e = 0; e < count; e++) if (angle >= (edges[e] ?? 0)) k = e;
    shard[bin] = k;
  }
  // Cracks widen outwards and with the amount (in output pixels); the flash fills the middle.
  const crackWidth = (r: number) => amount * (0.6 + 0.02 * r);
  const flashReach = 0.12 + 0.2 * amount;
  const flash = Math.min(1, 1.3 * amount);
  return (xy, from, to, light) => {
    for (let y = from, m = from * width * 2, i = from * width; y < to; y++) {
      const py = y + 0.5 - cy;
      const dy = py / ry;
      for (let x = 0; x < width; x++, m += 2, i++) {
        const px = x + 0.5 - cx;
        const dx = px / rx;
        const t = Math.sqrt(dx * dx + dy * dy);
        if (t >= 1 || t === 0 || amount <= 0) {
          xy[m] = x + 0.5;
          xy[m + 1] = y + 0.5;
          if (light) light[i] = t === 0 ? flash : 0;
          continue;
        }
        const angle = Math.atan2(dy, dx);
        const k =
          shard[
            Math.min(shardBins - 1, Math.floor(((angle + Math.PI) / (2 * Math.PI)) * shardBins))
          ] ?? 0;
        const reach = 1 - amount * (push[k] ?? 1) * (1 - t * t);
        // The twist fades out towards the rim, which stays put.
        const a = (turn[k] ?? 0) * amount * (1 - t);
        const c = Math.cos(a) * reach;
        const s = Math.sin(a) * reach;
        xy[m] = cx + (dx * c - dy * s) * rx;
        xy[m + 1] = cy + (dx * s + dy * c) * ry;
        if (!light) continue;
        // Distance in pixels to the nearer edge of the shard.
        const lo = edges[k] ?? 0;
        const hi = k + 1 < count ? (edges[k + 1] ?? 0) : (edges[0] ?? 0) + 2 * Math.PI;
        let off = Math.min(angle - lo, hi - angle);
        if (off < 0) off = Math.min(angle + 2 * Math.PI - lo, hi - angle - 2 * Math.PI);
        const r = Math.sqrt(px * px + py * py);
        const gap = Math.abs(off) * r;
        const crack = crackWidth(r);
        let lit = 0.08 * amount * (shade[k] ?? 0) * (1 - t);
        if (gap < crack) lit -= 0.75 * (1 - gap / crack) * (1 - t);
        if (t < flashReach) {
          const f = 1 - t / flashReach;
          lit += flash * f * f;
        }
        light[i] = Math.max(-1, Math.min(1, lit));
      }
    }
  };
}

/** Strength 1-10 of the warp effects, the player's value (swirl also takes -10 to -1). */
export const warpStrength = { min: 1, max: 10, default: 5 } as const;

/** The share (0-1] of the strongest warp that a strength gives. */
const share = (strength: number) => Math.min(1, Math.max(0, strength / warpStrength.max));

/**
 * The turn in the middle of a swirl, in radians: two whole turns at 10, most of one at 5; a
 * negative strength turns the other way.
 */
export const swirlAngle = (strength: number) =>
  Math.sign(strength) * 4 * Math.PI * share(Math.abs(strength)) ** 1.25;

/** How many times a bulge magnifies its middle: 3 at the default, 5 at 10. */
export const bulgeMagnification = (strength: number) => 1 + 0.4 * strength;

/** Implode's exponent: already visible at 1, strong but never a single point at 10. */
export const implodeAmount = (strength: number) => 0.25 + 0.055 * strength;
/**
 * Explode's push: a third at 1, so the shards already break apart, up to 0.75 at 10 (the middle
 * magnified 4 times at most).
 */
export const explodeAmount = (strength: number) => 0.3 + 0.045 * strength;

/** A swirl; a strength of 0 leaves the image as it is (no loop of identical frames). */
export async function swirl(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
  budget?: FrameBudget,
): Promise<Frames> {
  const angle = swirlAngle(strength);
  if (angle === 0) return { ...frames, delay: [...frames.delay] };
  return poseWarp(
    frames,
    (amount) => swirlField(frames.width, frames.pageHeight, angle * amount),
    plain,
    signal,
    budget,
  );
}

export function bulge(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
  budget?: FrameBudget,
): Promise<Frames> {
  const most = 1 - 1 / bulgeMagnification(strength);
  return poseWarp(
    frames,
    (amount) => bulgeField(frames.width, frames.pageHeight, most * amount),
    plain,
    signal,
    budget,
  );
}

export function implode(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
  budget?: FrameBudget,
): Promise<Frames> {
  const most = implodeAmount(strength);
  return poseWarp(
    frames,
    (amount) => implodeField(frames.width, frames.pageHeight, most * amount),
    plain,
    signal,
    budget,
  );
}

export function explode(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
  budget?: FrameBudget,
): Promise<Frames> {
  const most = explodeAmount(strength);
  return poseWarp(
    frames,
    (amount) => explodeField(frames.width, frames.pageHeight, most * amount),
    { lit: true },
    signal,
    budget,
  );
}

/**
 * Wave: rows slide sideways along a sine down the frame and columns up and down along a sine
 * across it (half as far), both travelling with `phase` (0-1 of a cycle). The frame is zoomed in by
 * the amplitude, so no edge ever shows.
 */
export function waveField(
  width: number,
  height: number,
  amplitude: number,
  wavelength: number,
  phase: number,
): WarpField {
  const cx = width / 2;
  const cy = height / 2;
  const ax = Math.min(amplitude, width / 4);
  const ay = Math.min(amplitude / 2, height / 4);
  const kx = 1 - (2 * ax) / width;
  const ky = 1 - (2 * ay) / height;
  const turn = 2 * Math.PI * phase;
  const k = (2 * Math.PI) / Math.max(1, wavelength);
  // Each row's sideways shift and each column's vertical one, once per frame.
  const shiftX = Float32Array.from(
    { length: height },
    (_, y) => ax * Math.sin(k * (y + 0.5) + turn),
  );
  const shiftY = Float32Array.from(
    { length: width },
    (_, x) => ay * Math.sin(k * (x + 0.5) + turn),
  );
  return (xy, from, to) => {
    for (let y = from, m = from * width * 2; y < to; y++) {
      const sy = cy + (y + 0.5 - cy) * ky;
      const dx = shiftX[y] ?? 0;
      for (let x = 0; x < width; x++, m += 2) {
        xy[m] = cx + (x + 0.5 - cx) * kx + dx;
        xy[m + 1] = sy + (shiftY[x] ?? 0);
      }
    }
  };
}

/** Steps per pixel of the ripple's slope table. */
const rippleSteps = 4;

/**
 * Ripple: rings travelling out from the centre, like a pond after a stone. The surface's slope,
 * cos(2π (r / wavelength - phase)), fading in over the first wavelength so the middle holds still,
 * pushes each point along its radius by up to `amplitude` (refraction) and lights it from the top
 * left, a narrow glint up to `gloss` on the slopes facing the light and a softer shade on the
 * others, so the rings catch the light. Zoomed in by the amplitude so no edge shows.
 * The slope is tabulated by distance once per frame (`rippleSteps` points per pixel).
 */
export function rippleField(
  width: number,
  height: number,
  amplitude: number,
  wavelength: number,
  phase: number,
  gloss = 0,
): WarpField {
  const cx = width / 2;
  const cy = height / 2;
  const a = Math.min(amplitude, width / 4, height / 4);
  const kx = 1 - (2 * a) / width;
  const ky = 1 - (2 * a) / height;
  const lambda = Math.max(1, wavelength);
  const k = (2 * Math.PI) / lambda;
  const turn = 2 * Math.PI * phase;
  const slope = new Float64Array(Math.ceil(Math.hypot(cx, cy) * rippleSteps) + 2);
  for (let j = 0; j < slope.length; j++) {
    const r = j / rippleSteps;
    slope[j] = Math.cos(k * r - turn) * Math.min(1, r / lambda);
  }
  // Light from the top left: a slope facing it is bright.
  const lx = -Math.SQRT1_2;
  const ly = -Math.SQRT1_2;
  return (xy, from, to, light) => {
    for (let y = from, m = from * width * 2, i = from * width; y < to; y++) {
      const dy = y + 0.5 - cy;
      for (let x = 0; x < width; x++, m += 2, i++) {
        const dx = x + 0.5 - cx;
        const r = Math.sqrt(dx * dx + dy * dy);
        const f = r * rippleSteps;
        const j = Math.floor(f);
        const s0 = slope[j] ?? 0;
        const sloped = s0 + ((slope[j + 1] ?? 0) - s0) * (f - j);
        // Along the radius: 0 at the centre, where there is no radius to follow.
        const along = r > 0 ? sloped / r : 0;
        xy[m] = cx + dx * kx + dx * a * along;
        xy[m + 1] = cy + dy * ky + dy * a * along;
        if (light) {
          // How squarely the slope faces the light (-1 to 1). Glints are a narrow specular
          // highlight (fourth power) and the far sides a softer shade (squared, half as deep), so
          // a photo keeps its colours between the rings instead of under grey bands.
          const facing = along * (dx * lx + dy * ly);
          const f2 = facing * facing;
          light[i] = facing > 0 ? gloss * f2 * f2 : -0.5 * gloss * f2;
        }
      }
    }
  };
}

/**
 * A still's moving warps: this many frames, one cycle. Kept short because the GIF encode costs
 * far more than the warp, about 0.1 s a frame of a 512 px photo.
 */
const motion = { frames: 12, delay: 80, periodMs: 1000 } as const;

/** Wave and ripple sizes from a frame's short side and the strength. */
export const waveAmplitude = (short: number, strength: number) => short * 0.008 * strength;
export const waveLength = (short: number) => short / 2;
export const rippleLength = (short: number) => short / 5;
export const rippleAmplitude = (short: number, strength: number) =>
  rippleLength(short) * (0.05 + 0.01 * strength);
/** How bright the ripples' glints get: about a third of the way to white at most. */
export const rippleGloss = (strength: number) => 0.25 + 0.012 * strength;

export function wave(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
  budget?: FrameBudget,
): Promise<Frames> {
  const short = Math.min(frames.width, frames.pageHeight);
  const amplitude = waveAmplitude(short, strength);
  return motionWarp(
    frames,
    motion,
    (phase) => waveField(frames.width, frames.pageHeight, amplitude, waveLength(short), phase),
    plain,
    signal,
    budget,
  );
}

export function ripple(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
  budget?: FrameBudget,
): Promise<Frames> {
  const short = Math.min(frames.width, frames.pageHeight);
  const amplitude = rippleAmplitude(short, strength);
  const gloss = rippleGloss(strength);
  return motionWarp(
    frames,
    motion,
    (phase) =>
      rippleField(frames.width, frames.pageHeight, amplitude, rippleLength(short), phase, gloss),
    { lit: true },
    signal,
    budget,
  );
}
