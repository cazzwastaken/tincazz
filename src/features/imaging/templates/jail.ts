import type { DecodeOptions } from '../decode.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  sampleFrames,
} from '../frames.js';
import { blendOver, forRowSlices, renderPages } from '../raster.js';
import { clamp, fractalNoise, svgDoc, svgRaster } from './draw.js';

/** Decodes at the rung's width, keeping the frames the encode budget allows for that page. */
export function jailDecode(
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
): DecodeOptions {
  return {
    maxWidth,
    upscale: true,
    maxFrames: (width, pageHeight) => budgetFrames(width * pageHeight, budget),
    signal,
  };
}

/** Where the bars stand in a `width` x `height` picture: centres, bar width and crossbar rows. */
export function jailBars(width: number, height: number) {
  const count = clamp(Math.round(width / 70), 3, 9);
  const gap = width / count;
  const bar = Math.max(4, Math.round(gap * 0.2));
  const centres = Array.from({ length: count }, (_, k) => Math.round((k + 0.5) * gap));
  const cross = Math.max(4, Math.round(bar * 1.05));
  const rows = [Math.round(height * 0.12), Math.round(height * 0.86)];
  return { centres, bar, cross, rows };
}

/** The steel: shaded round bars with soft shadows, two flat crossbars with rivets, a vignette. */
function barsSvg(width: number, height: number): string {
  const { centres, bar, cross, rows } = jailBars(width, height);
  const half = bar / 2;
  const blur = (bar * 0.45).toFixed(1);
  const shadows = centres
    .map(
      (c) =>
        `<rect x="${(c - half + bar * 0.75).toFixed(1)}" y="0" width="${bar}" height="${height}"/>`,
    )
    .join('');
  const crossShadows = rows
    .map(
      (r) =>
        `<rect x="0" y="${(r - cross / 2 + cross * 0.6).toFixed(1)}" width="${width}" height="${cross}"/>`,
    )
    .join('');
  const bars = centres
    .map(
      (c) =>
        `<rect x="${(c - half).toFixed(1)}" y="-2" width="${bar}" height="${height + 4}" fill="url(#bar)"/>`,
    )
    .join('');
  const crossbars = rows
    .map(
      (r) =>
        `<rect x="-2" y="${(r - cross / 2).toFixed(1)}" width="${width + 4}" height="${cross}" fill="url(#flat)"/>` +
        `<rect x="-2" y="${(r - cross / 2).toFixed(1)}" width="${width + 4}" height="${Math.max(1, cross * 0.12).toFixed(1)}" fill="#c9ced6" opacity="0.7"/>`,
    )
    .join('');
  const rivets = rows
    .flatMap((r) =>
      centres.map(
        (c) =>
          `<circle cx="${c}" cy="${r}" r="${(bar * 0.34).toFixed(1)}" fill="url(#rivet)" stroke="#16181b" stroke-width="${Math.max(0.6, bar * 0.06).toFixed(1)}"/>`,
      ),
    )
    .join('');
  return svgDoc(
    width,
    height,
    `<defs>
      <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#0d0e10"/><stop offset="0.18" stop-color="#3b3f45"/>
        <stop offset="0.38" stop-color="#d6dbe2"/><stop offset="0.5" stop-color="#8d939b"/>
        <stop offset="0.8" stop-color="#2c2f34"/><stop offset="1" stop-color="#08090a"/>
      </linearGradient>
      <linearGradient id="flat" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#9aa0a8"/><stop offset="0.45" stop-color="#5a5f66"/>
        <stop offset="1" stop-color="#1b1d20"/>
      </linearGradient>
      <radialGradient id="rivet" cx="0.35" cy="0.35" r="0.7">
        <stop offset="0" stop-color="#eef1f5"/><stop offset="0.5" stop-color="#7c828a"/><stop offset="1" stop-color="#1d1f22"/>
      </radialGradient>
      <radialGradient id="dim" cx="0.5" cy="0.45" r="0.75">
        <stop offset="0.45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.55"/>
      </radialGradient>
      <filter id="soft" x="-20%" y="-5%" width="140%" height="110%"><feGaussianBlur stdDeviation="${blur}"/></filter>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#dim)"/>
    <g fill="#000" opacity="0.45" filter="url(#soft)">${shadows}${crossShadows}</g>
    ${bars}${crossbars}${rivets}`,
  );
}

/**
 * Jail: the picture in greyscale (transparent parts show a concrete wall) behind steel bars. An
 * animation keeps its frames, up to the encode budget.
 */
export async function applyJail(
  source: Frames,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  const { width, pageHeight: height } = source;
  const frames = sampleFrames(source, budgetFrames(width * height, budget));
  const overlay = await svgRaster(barsSvg(width, height));
  const wall = await fractalNoise(width, height, Math.max(4, width / 6), 4, 0x3a11);
  signal?.throwIfAborted();
  const bytes = width * height * 4;
  const row = width * 4;
  const data = await renderPages({ width, pageHeight: height }, frames.pages, signal, async (k) => {
    const src = frames.data.subarray(k * bytes, (k + 1) * bytes);
    const out = Buffer.alloc(bytes);
    // A slice of rows at a time, the bars blended over it, so a tall page never holds the loop.
    await forRowSlices(
      width,
      height,
      (start, end) => {
        for (let i = start * row, p = start * width; i < end * row; i += 4, p++) {
          const a = (src[i + 3] ?? 0) / 255;
          const y = 0.299 * (src[i] ?? 0) + 0.587 * (src[i + 1] ?? 0) + 0.114 * (src[i + 2] ?? 0);
          const grey = clamp((y - 128) * 1.12 + 120, 0, 255);
          const concrete = 46 + 44 * (wall[p] ?? 0.5);
          const v = Math.round(grey * a + concrete * (1 - a));
          out[i] = v;
          out[i + 1] = v;
          out[i + 2] = Math.min(255, v + 3);
          out[i + 3] = 255;
        }
        const rows = { width, height: end - start };
        blendOver(
          out.subarray(start * row, end * row),
          rows,
          { ...rows, data: overlay.data.subarray(start * row, end * row) },
          0,
          0,
        );
      },
      { signal },
    );
    return out;
  });
  return { ...frames, data };
}
