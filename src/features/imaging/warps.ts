import type { Frames } from './frames.js';
import { motionWarp, poseWarp, type WarpField, type WarpLook } from './warp.js';

/** Warps sample inside the frame; a sample rounded just past its edge reads the edge pixel. */
const inside: WarpLook = { edge: 'clamp' };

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

/**
 * Explode: the opposite of implode, t · sin(πt/2)^amount: the middle blows up towards the viewer
 * and the rim stays put.
 */
export function explodeField(width: number, height: number, amount: number): WarpField {
  return lensField(width, height, (t) => t * Math.sin((Math.PI * t) / 2) ** amount);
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

/** Implode's and explode's exponents: strong but never a single point at 10. */
export const implodeAmount = (strength: number) => 0.08 * strength;
export const explodeAmount = (strength: number) => 0.15 * strength;

/** A swirl; a strength of 0 leaves the image as it is (no loop of identical frames). */
export async function swirl(
  frames: Frames,
  strength: number,
  signal?: AbortSignal,
): Promise<Frames> {
  const angle = swirlAngle(strength);
  if (angle === 0) return { ...frames, delay: [...frames.delay] };
  return poseWarp(
    frames,
    (amount) => swirlField(frames.width, frames.pageHeight, angle * amount),
    inside,
    signal,
  );
}

export function bulge(frames: Frames, strength: number, signal?: AbortSignal): Promise<Frames> {
  const most = 1 - 1 / bulgeMagnification(strength);
  return poseWarp(
    frames,
    (amount) => bulgeField(frames.width, frames.pageHeight, most * amount),
    inside,
    signal,
  );
}

export function implode(frames: Frames, strength: number, signal?: AbortSignal): Promise<Frames> {
  const most = implodeAmount(strength);
  return poseWarp(
    frames,
    (amount) => implodeField(frames.width, frames.pageHeight, most * amount),
    inside,
    signal,
  );
}

export function explode(frames: Frames, strength: number, signal?: AbortSignal): Promise<Frames> {
  const most = explodeAmount(strength);
  return poseWarp(
    frames,
    (amount) => explodeField(frames.width, frames.pageHeight, most * amount),
    inside,
    signal,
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
 * left by up to `gloss`, so the rings catch the light. Zoomed in by the amplitude so no edge shows.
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
        if (light) light[i] = gloss * along * (dx * lx + dy * ly);
      }
    }
  };
}

/**
 * A still's moving warps: this many frames, one cycle. Kept short because the GIF encode costs
 * far more than the warp, about 0.4 s a frame for a 512 px photo.
 */
const motion = { frames: 12, delay: 80, periodMs: 1000 } as const;

/** Wave and ripple sizes from a frame's short side and the strength. */
export const waveAmplitude = (short: number, strength: number) => short * 0.008 * strength;
export const waveLength = (short: number) => short / 2;
export const rippleLength = (short: number) => short / 5;
export const rippleAmplitude = (short: number, strength: number) =>
  rippleLength(short) * (0.05 + 0.01 * strength);
/** How strongly the ripples catch the light: a quarter of the way to white at the default. */
export const rippleGloss = (strength: number) => 0.1 + 0.03 * strength;

export function wave(frames: Frames, strength: number, signal?: AbortSignal): Promise<Frames> {
  const short = Math.min(frames.width, frames.pageHeight);
  const amplitude = waveAmplitude(short, strength);
  return motionWarp(
    frames,
    motion,
    (phase) => waveField(frames.width, frames.pageHeight, amplitude, waveLength(short), phase),
    inside,
    signal,
  );
}

export function ripple(frames: Frames, strength: number, signal?: AbortSignal): Promise<Frames> {
  const short = Math.min(frames.width, frames.pageHeight);
  const amplitude = rippleAmplitude(short, strength);
  const gloss = rippleGloss(strength);
  return motionWarp(
    frames,
    motion,
    (phase) =>
      rippleField(frames.width, frames.pageHeight, amplitude, rippleLength(short), phase, gloss),
    { edge: 'clamp', lit: true },
    signal,
  );
}
