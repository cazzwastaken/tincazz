import type { DecodeOptions } from '../decode.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  sampleFrames,
} from '../frames.js';
import { blendOver, type Raster, renderPages } from '../raster.js';
import {
  clamp,
  ensureTemplateFonts,
  escapeXml,
  hashSeed,
  svgDoc,
  svgFonts,
  svgRaster,
} from './draw.js';

/**
 * Parody watermarks, text only and drawn in our own style (no logos), each also a prefix alias
 * (`?ifunny`). Menu order.
 */
export const watermarkStyles = [
  'ifunny',
  'hypercam',
  'bandicam',
  'shutterstock',
  'imgflip',
] as const;
export type WatermarkStyle = (typeof watermarkStyles)[number];

export function isWatermarkStyle(value: string): value is WatermarkStyle {
  return (watermarkStyles as readonly string[]).includes(value);
}

/** The menu label of each style. */
export const watermarkLabels: { readonly [S in WatermarkStyle]: string } = {
  ifunny: 'iFunny (bar at the bottom)',
  hypercam: 'Unregistered HyperCam 2',
  bandicam: 'Bandicam (top centre)',
  shutterstock: 'Shutterstock (stock photo grid)',
  imgflip: 'imgflip.com (bottom left)',
};

/** Strip styles grow the page a little, so the photo keeps a little headroom. */
export const watermarkDecodeBudget = 0.85;

/** Decodes at the rung's width, keeping the frames the encode budget allows for the page and its strip. */
export function watermarkDecode(
  style: WatermarkStyle,
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
): DecodeOptions {
  return {
    maxWidth,
    upscale: true,
    budget: watermarkDecodeBudget,
    maxFrames: (width, pageHeight) =>
      budgetFrames(width * (pageHeight + watermarkStripHeight(style, width)), budget),
    signal,
  };
}

/** Height of the strip a style adds under the picture (0 for an overlay only). */
export function watermarkStripHeight(style: WatermarkStyle, width: number): number {
  if (style === 'ifunny') return Math.max(14, Math.round(width * 0.05));
  if (style === 'shutterstock') return Math.max(18, Math.round(width * 0.075));
  return 0;
}

/** A ten-digit stock photo ID, stable for the same picture. */
export function stockImageId(frames: Pick<Frames, 'data' | 'width' | 'pageHeight'>): string {
  let sample = `${frames.width}x${frames.pageHeight}:`;
  const step = Math.max(1, Math.floor(frames.data.length / 512));
  for (let i = 0; i < frames.data.length; i += step)
    sample += String.fromCharCode(frames.data[i] ?? 0);
  return String(1_000_000_000 + (hashSeed(sample) % 1_000_000_000));
}

function overlaySvg(style: WatermarkStyle, width: number, height: number): string {
  switch (style) {
    case 'hypercam': {
      const size = clamp(Math.round(width * 0.032), 10, 18);
      const text = 'Unregistered HyperCam 2';
      const boxWidth = Math.round(size * 0.56 * text.length + size * 0.8);
      return svgDoc(
        width,
        height,
        `<rect x="0" y="0" width="${boxWidth}" height="${Math.round(size * 1.45)}" fill="#ffffff"/>
        <text x="${Math.round(size * 0.35)}" y="${Math.round(size * 1.08)}" font-family="${svgFonts.sans}" font-size="${size}" fill="#000000">${text}</text>`,
      );
    }
    case 'bandicam': {
      const size = clamp(Math.round(width * 0.058), 12, 34);
      return svgDoc(
        width,
        height,
        `<text x="${width / 2}" y="${Math.round(size * 1.25)}" text-anchor="middle" font-family="${svgFonts.sans}" font-weight="600" font-size="${size}" stroke="#0a1a2e" stroke-width="${(size * 0.14).toFixed(1)}" stroke-linejoin="round" paint-order="stroke" fill="#ffffff">www.<tspan fill="#5ab4ff">Bandicam</tspan>.com</text>`,
      );
    }
    case 'imgflip': {
      const size = clamp(Math.round(width * 0.034), 10, 18);
      const text = 'imgflip.com';
      const boxWidth = Math.round(size * 0.58 * text.length + size);
      const boxHeight = Math.round(size * 1.5);
      return svgDoc(
        width,
        height,
        `<rect x="0" y="${height - boxHeight}" width="${boxWidth}" height="${boxHeight}" fill="#000000" opacity="0.55"/>
        <text x="${Math.round(size * 0.5)}" y="${height - Math.round(size * 0.42)}" font-family="${svgFonts.sans}" font-size="${size}" fill="#f2f2f2">${text}</text>`,
      );
    }
    case 'shutterstock': {
      const size = clamp(Math.round(width * 0.075), 12, 40);
      const across = size * 10;
      const down = size * 3.6;
      const rows: string[] = [];
      const diagonal = Math.hypot(width, height);
      let row = 0;
      for (let y = -diagonal; y < diagonal; y += down, row++) {
        for (let x = -diagonal + (row % 2) * (across / 2); x < diagonal; x += across) {
          rows.push(`<text x="${x.toFixed(0)}" y="${y.toFixed(0)}">shutterstock</text>`);
        }
      }
      const lines: string[] = [];
      for (let k = -6; k <= 6; k++) {
        const x = width / 2 + k * across * 0.9;
        lines.push(
          `<line x1="${x.toFixed(0)}" y1="${-diagonal}" x2="${x.toFixed(0)}" y2="${diagonal}"/>`,
        );
      }
      return svgDoc(
        width,
        height,
        `<g transform="rotate(-28 ${width / 2} ${height / 2})">
          <g stroke="#ffffff" stroke-width="${Math.max(1, size * 0.04).toFixed(1)}" opacity="0.28">${lines.join('')}</g>
          <g font-family="${svgFonts.sans}" font-weight="600" font-size="${size}" text-anchor="middle" fill="#ffffff" fill-opacity="0.42" stroke="#000000" stroke-opacity="0.18" stroke-width="${Math.max(0.6, size * 0.03).toFixed(1)}">${rows.join('')}</g>
        </g>`,
      );
    }
    case 'ifunny':
      return svgDoc(width, height, '');
  }
}

function stripSvg(style: WatermarkStyle, width: number, height: number, imageId: string): string {
  if (style === 'ifunny') {
    const size = Math.round(height * 0.62);
    return svgDoc(
      width,
      height,
      `<rect width="${width}" height="${height}" fill="#1b1b1d"/>
      <text x="${width - Math.round(height * 0.4)}" y="${Math.round(height * 0.72)}" text-anchor="end" font-family="${svgFonts.sans}" font-weight="600" font-size="${size}" fill="#ffc400">ifunny<tspan fill="#d8d8d8">.co</tspan></text>`,
    );
  }
  const size = Math.round(height * 0.5);
  const small = Math.max(8, Math.round(height * 0.26));
  return svgDoc(
    width,
    height,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>
    <text x="${Math.round(height * 0.35)}" y="${Math.round(height * 0.68)}" font-family="${svgFonts.sans}" font-weight="600" font-size="${size}" fill="#111111">shutterstock</text>
    <text x="${width - Math.round(height * 0.35)}" y="${Math.round(height * 0.42)}" text-anchor="end" font-family="${svgFonts.sans}" font-size="${small}" fill="#555555">IMAGE ID: ${escapeXml(imageId)}</text>
    <text x="${width - Math.round(height * 0.35)}" y="${Math.round(height * 0.8)}" text-anchor="end" font-family="${svgFonts.sans}" font-size="${small}" fill="#555555">www.shutterstock.com</text>`,
  );
}

/**
 * A parody watermark over every frame: overlays drawn over the picture, and for `ifunny` and
 * `shutterstock` a strip added under it. Text only, in the bundled fonts.
 */
export async function applyWatermark(
  source: Frames,
  style: WatermarkStyle,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  await ensureTemplateFonts();
  const { width, pageHeight: photoHeight } = source;
  const stripHeight = watermarkStripHeight(style, width);
  const height = photoHeight + stripHeight;
  const frames = sampleFrames(source, budgetFrames(width * height, budget));
  const imageId = stockImageId(frames);
  const overlay = await svgRaster(overlaySvg(style, width, photoHeight));
  const strip: Raster | null =
    stripHeight > 0 ? await svgRaster(stripSvg(style, width, stripHeight, imageId)) : null;
  signal?.throwIfAborted();
  const photoBytes = width * photoHeight * 4;
  const canvas = { width, height };
  const data = await renderPages({ width, pageHeight: height }, frames.pages, signal, async (k) => {
    const out = Buffer.alloc(width * height * 4);
    frames.data.copy(out, 0, k * photoBytes, (k + 1) * photoBytes);
    blendOver(out, canvas, overlay, 0, 0);
    if (strip) strip.data.copy(out, photoBytes);
    return out;
  });
  return { ...frames, data, pageHeight: height, delay: [...frames.delay] };
}
