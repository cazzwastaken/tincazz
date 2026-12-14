import type { DecodeOptions } from '../decode.js';
import type { Frames } from '../frames.js';
import { photoDecode } from './draw.js';
import { applyPainting, paintingMinHeight, paintingPhotoWidth } from './painting.js';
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
export const frameAnimatedScale = 0.75;

/**
 * Decodes at twice the photo's width (`photoDecode`) with no decode budget: the photo is
 * cover-cropped into a box of a clamped shape, so the scene's size never follows the source's
 * height. The decode keeps the frames an animated scene can use (from a lower bound of its size);
 * each style caps them to its real size.
 */
export function frameDecode(
  style: FrameStyle,
  maxWidth: number,
  signal?: AbortSignal,
): DecodeOptions {
  const scene = Math.round(maxWidth * frameAnimatedScale);
  switch (style) {
    case 'polaroid':
      return photoDecode(polaroidPhotoSide(maxWidth), maxWidth, signal, () => {
        return scene * polaroidHeight(scene);
      });
    case 'tv':
      return photoDecode(tvScreenWidth(maxWidth), maxWidth, signal, () => {
        return scene * tvLayout(scene).height;
      });
    case 'painting':
      return photoDecode(paintingPhotoWidth(maxWidth), maxWidth, signal, (width, pageHeight) => {
        return scene * paintingMinHeight(scene, { width, pageHeight });
      });
  }
}

/** Draws the frame style around every frame; `caption` (sanitised, may be empty) labels it. */
export function applyFrame(
  frames: Frames,
  style: FrameStyle,
  caption: string,
  maxWidth: number,
  signal?: AbortSignal,
): Promise<Frames> {
  switch (style) {
    case 'painting':
      return applyPainting(frames, caption, maxWidth, signal);
    case 'polaroid':
      return applyPolaroid(frames, caption, maxWidth, signal);
    case 'tv':
      return applyTv(frames, caption, maxWidth, signal);
  }
}
