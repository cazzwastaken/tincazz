import type { DecodeOptions } from '../decode.js';
import type { Frames } from '../frames.js';
import { applyPainting, paintingPhotoWidth } from './painting.js';
import { applyPolaroid, polaroidPhotoSide } from './polaroid.js';
import { applyTv, tvScreenWidth } from './tv.js';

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

/**
 * Decodes at the photo's width with no decode budget: the photo is cover-cropped into a box of a
 * clamped shape, so the scene's size never follows the source's height, and the frames kept are
 * capped by the encode budget (`frameCap`) of the whole scene.
 */
export function frameDecode(
  style: FrameStyle,
  maxWidth: number,
  signal?: AbortSignal,
): DecodeOptions {
  const width =
    style === 'polaroid'
      ? polaroidPhotoSide(maxWidth)
      : style === 'tv'
        ? tvScreenWidth(maxWidth)
        : paintingPhotoWidth(maxWidth);
  return { maxWidth: width, upscale: true, signal };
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
