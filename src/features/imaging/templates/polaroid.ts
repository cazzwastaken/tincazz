import sharp from 'sharp';
import { signatureFont } from '../fonts.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  sampleFrames,
} from '../frames.js';
import {
  blendOver,
  forRowSlices,
  type Raster,
  rawInput,
  renderPages,
  renderTextRaster,
  yieldToLoop,
} from '../raster.js';
import { escapeMarkup } from '../text.js';
import {
  alphaBounds,
  clamp,
  coverPage,
  cropRaster,
  ensureTemplateFonts,
  fractalNoise,
  resizeRaster,
  svgDoc,
  svgRaster,
  valueNoise,
} from './draw.js';
import { trimRaster } from './paper.js';

/** The square photo's side on a board `width` wide. */
export function polaroidPhotoSide(width: number): number {
  return Math.max(16, Math.round(width * 0.56));
}

/** The tilt of the card, in degrees. */
const tilt = -4;

/** The card around a photo `side` px square: borders, the wide bottom for writing. */
export function polaroidCard(side: number) {
  const border = Math.max(4, Math.round(side * 0.075));
  const bottom = Math.max(12, Math.round(side * 0.3));
  return { border, bottom, width: side + 2 * border, height: side + border + bottom };
}

/** Height of a board `width` wide: the card and a margin for its tilt. */
export function polaroidHeight(width: number): number {
  return Math.round(polaroidCard(polaroidPhotoSide(width)).height * 1.16);
}

/** A cork board: warm brown, mottled, with dark pits. */
async function cork(width: number, height: number): Promise<Buffer> {
  const out = Buffer.alloc(width * height * 4);
  const mottle = await fractalNoise(width, height, Math.max(6, width / 10), 3, 0xc0e);
  await yieldToLoop();
  const pits = valueNoise(width, height, 1.6, 0xc0f);
  await yieldToLoop();
  const flecks = valueNoise(width, height, 2.4, 0xc10);
  await forRowSlices(width, height, (start, end) => {
    for (let p = start * width; p < end * width; p++) {
      const i = p * 4;
      let m = 0.78 + 0.32 * (mottle[p] ?? 0.5);
      const pit = pits[p] ?? 0.5;
      if (pit > 0.78) m *= 0.62;
      else if ((flecks[p] ?? 0.5) < 0.18) m *= 1.12;
      out[i] = clamp(Math.round(188 * m), 0, 255);
      out[i + 1] = clamp(Math.round(138 * m), 0, 255);
      out[i + 2] = clamp(Math.round(88 * m), 0, 255);
      out[i + 3] = 255;
    }
  });
  return out;
}

/** The caption in a handwriting face, in pen blue, shrunk to fit the card's bottom. */
async function handwriting(text: string, width: number, maxHeight: number): Promise<Raster> {
  let size = Math.round(maxHeight * 0.62);
  for (;;) {
    const raster = trimRaster(
      await renderTextRaster(`<span foreground="#1d2b63">${escapeMarkup(text)}</span>`, {
        font: signatureFont(size),
        width,
      }),
    );
    if (raster.height <= maxHeight && raster.width <= width) return raster;
    if (size <= 10) {
      const scale = Math.min(maxHeight / raster.height, width / raster.width);
      return resizeRaster(raster, raster.width * scale, raster.height * scale);
    }
    size = Math.max(10, Math.floor(size * 0.88));
  }
}

/**
 * Polaroid: the picture as a square instant photo, tilted and pinned to a cork board, with the
 * caption (sanitised, may be empty) handwritten under it.
 */
export async function applyPolaroid(
  source: Frames,
  caption: string,
  maxWidth: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  await ensureTemplateFonts();
  const width = source.pages > 1 ? Math.round(maxWidth * 0.75) : maxWidth;
  const side = polaroidPhotoSide(width);
  const card = polaroidCard(side);
  const height = polaroidHeight(width);
  const canvas = { width, height };
  const u = width / 100;

  // The card face (white, the caption), drawn flat; each frame adds its photo, then turns it.
  const face = (
    await svgRaster(
      svgDoc(
        card.width,
        card.height,
        `<defs><linearGradient id="paper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbfaf6"/><stop offset="1" stop-color="#ebe8df"/></linearGradient></defs>
        <rect width="${card.width}" height="${card.height}" fill="url(#paper)"/>
        <rect x="${card.border - 1}" y="${card.border - 1}" width="${side + 2}" height="${side + 2}" fill="#d9d5cb"/>`,
      ),
    )
  ).data;
  if (caption) {
    const text = await handwriting(
      caption,
      Math.round(side * 0.95),
      Math.round(card.bottom * 0.78),
    );
    blendOver(
      face,
      { width: card.width, height: card.height },
      text,
      Math.round((card.width - text.width) / 2),
      side + card.border + Math.round((card.bottom - text.height) / 2),
    );
  }

  const background = await cork(width, height);
  // A soft shadow of the turned card, offset down and right.
  const cx = width / 2;
  const cy = height / 2 + 1.5 * u;
  const shadow = await svgRaster(
    svgDoc(
      width,
      height,
      `<filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${(1.8 * u).toFixed(1)}"/></filter>
      <rect x="${cx - card.width / 2 + 1.2 * u}" y="${cy - card.height / 2 + 2 * u}" width="${card.width}" height="${card.height}" fill="#000" opacity="0.55" filter="url(#b)" transform="rotate(${tilt} ${cx} ${cy})"/>`,
    ),
  );
  blendOver(background, canvas, shadow, 0, 0);
  const pinCanvas = await svgRaster(
    svgDoc(
      width,
      height,
      `<defs><radialGradient id="pin" cx="0.35" cy="0.3" r="0.75"><stop offset="0" stop-color="#ff9a8a"/><stop offset="0.45" stop-color="#d1222a"/><stop offset="1" stop-color="#6d0a10"/></radialGradient></defs>
      <ellipse cx="${cx + 1.6 * u}" cy="${cy - card.height / 2 + 4.6 * u}" rx="${2.6 * u}" ry="${1.6 * u}" fill="#000" opacity="0.35"/>
      <circle cx="${cx}" cy="${cy - card.height / 2 + 2.4 * u}" r="${2.8 * u}" fill="url(#pin)"/>
      <circle cx="${cx - 0.9 * u}" cy="${cy - card.height / 2 + 1.4 * u}" r="${0.8 * u}" fill="#ffffff" opacity="0.7"/>`,
    ),
  );
  // Only the pin's own pixels are drawn on each frame.
  const pinBox = alphaBounds(pinCanvas) ?? { left: 0, top: 0, width: 1, height: 1 };
  const pin = cropRaster(pinCanvas, pinBox);
  signal?.throwIfAborted();

  const frames = sampleFrames(source, budgetFrames(width * height, budget));
  const data = await renderPages({ width, pageHeight: height }, frames.pages, signal, async (k) => {
    const photo = await coverPage(frames, k, side, side);
    const flat = Buffer.from(face);
    blendOver(
      flat,
      { width: card.width, height: card.height },
      { data: photo, width: side, height: side },
      card.border,
      card.border,
    );
    // A transparent picture shows the card under it.
    const { data: turned, info } = await sharp(flat, rawInput(card.width, card.height))
      .rotate(tilt, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const out = Buffer.from(background);
    blendOver(
      out,
      canvas,
      { data: turned, width: info.width, height: info.height },
      Math.round(cx - info.width / 2),
      Math.round(cy - info.height / 2),
    );
    blendOver(out, canvas, pin, pinBox.left, pinBox.top);
    return out;
  });
  return { ...frames, data, width, pageHeight: height, delay: [...frames.delay] };
}
