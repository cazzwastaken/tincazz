import type { DecodeOptions } from '../decode.js';
import { type FrameBudget, type Frames, fullBudget } from '../frames.js';
import { photoDecode } from './draw.js';
import {
  applyPainting,
  paintingAnimatedScale,
  paintingPhotoWidth,
  paintingPixels,
} from './painting.js';
import { applyPolaroid, polaroidHeight, polaroidPhotoSide } from './polaroid.js';
import { applyTv, tvLayout, tvScreenWidth } from './tv.js';

/** `/frame` styles, in menu order. */
export const frameStyles = ['painting', 'polaroid', 'tv'] as const;
export type FrameStyle = (typeof frameStyles)[number];

export function isFrameStyle(value: string): value is FrameStyle {
  return (frameStyles as readonly string[]).includes(value);
}

export const frameLabels: { readonly [S in FrameStyle]: string } = {
  painting: 'Painting (gilded museum frame)',
  polaroid: 'Polaroid (pinned to a cork board)',
  tv: 'Retro TV',
};

/** An animated source makes a scene this share of the rung's width. */
export const frameAnimatedScale = paintingAnimatedScale;

/**
 * Decodes at twice the photo's width (`photoDecode`) with no decode budget: the photo is
 * cover-cropped into a box of a clamped shape, so the scene's size never follows the source's
 * height. The decode keeps the frames the animated scene can encode: its exact size (the painting's
 * placard measured with its caption).
 */
export function frameDecode(
  style: FrameStyle,
  caption: string,
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
): DecodeOptions {
  const scene = Math.round(maxWidth * frameAnimatedScale);
  switch (style) {
    case 'polaroid':
      return photoDecode(
        polaroidPhotoSide(maxWidth),
        maxWidth,
        () => scene * polaroidHeight(scene),
        budget,
        signal,
      );
    case 'tv':
      return photoDecode(
        tvScreenWidth(maxWidth),
        maxWidth,
        () => scene * tvLayout(scene).height,
        budget,
        signal,
      );
    case 'painting':
      return photoDecode(
        paintingPhotoWidth(maxWidth),
        maxWidth,
        (width, pageHeight) => paintingPixels(maxWidth, caption, { width, pageHeight }),
        budget,
        signal,
      );
  }
}

/** Draws the frame style around every frame; `caption` (sanitised, may be empty) labels it. */
export function applyFrame(
  frames: Frames,
  style: FrameStyle,
  caption: string,
  maxWidth: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  switch (style) {
    case 'painting':
      return applyPainting(frames, caption, maxWidth, signal, budget);
    case 'polaroid':
      return applyPolaroid(frames, caption, maxWidth, signal, budget);
    case 'tv':
      return applyTv(frames, caption, maxWidth, signal, budget);
  }
}
