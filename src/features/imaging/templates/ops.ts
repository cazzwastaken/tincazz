import type { DecodeOptions } from '../decode.js';
import type { Frames } from '../frames.js';
import { applyFrame, type FrameStyle, frameDecode } from './frame.js';
import { applyJail, jailDecode } from './jail.js';
import { applyRip, ripDecode } from './rip.js';
import { applyTriggered, triggeredDecode } from './triggered.js';
import { applyWanted, wantedDecode } from './wanted.js';
import { applyWatermark, type WatermarkStyle, watermarkDecode } from './watermark.js';

/**
 * An avatar template (`ImageOperation` kind `template`). Text in it is already sanitised and
 * resolved (names, rewards, years) by the command: rendering never looks anything up.
 */
export type TemplateOp =
  | { kind: 'triggered' }
  /** `name` may be empty; `reward` is the resolved line (see `rewardText`) */
  | { kind: 'wanted'; name: string; reward: string }
  | { kind: 'jail' }
  /** any part may be empty; `years` is `ripYears` of the user, if any */
  | { kind: 'rip'; name: string; years: string; epitaph: string }
  | { kind: 'watermark'; style: WatermarkStyle }
  /** `caption` may be empty */
  | { kind: 'frame'; style: FrameStyle; caption: string };

/** How a rung decodes the source for a template: the photo's box, sized from the rung. */
export function templateDecodeOptions(
  op: TemplateOp,
  maxWidth: number,
  signal?: AbortSignal,
): DecodeOptions {
  switch (op.kind) {
    case 'triggered':
      return triggeredDecode(maxWidth, signal);
    case 'wanted':
      return wantedDecode(maxWidth, signal);
    case 'jail':
      return jailDecode(maxWidth, signal);
    case 'rip':
      return ripDecode(maxWidth, signal);
    case 'watermark':
      return watermarkDecode(maxWidth, signal);
    case 'frame':
      return frameDecode(op.style, maxWidth, signal);
  }
}

/** Draws the template around (or over) every frame, for a ladder rung of `maxWidth`. */
export function applyTemplate(
  frames: Frames,
  op: TemplateOp,
  maxWidth: number,
  signal?: AbortSignal,
): Promise<Frames> {
  switch (op.kind) {
    case 'triggered':
      return applyTriggered(frames, maxWidth, signal);
    case 'wanted':
      return applyWanted(frames, op, maxWidth, signal);
    case 'jail':
      return applyJail(frames, signal);
    case 'rip':
      return applyRip(frames, op, maxWidth, signal);
    case 'watermark':
      return applyWatermark(frames, op.style, signal);
    case 'frame':
      return applyFrame(frames, op.style, op.caption, maxWidth, signal);
  }
}

/** The attachment name of a template's GIF. */
export function templateFileName(op: TemplateOp): string {
  return op.kind === 'watermark' || op.kind === 'frame' ? `${op.style}.gif` : `${op.kind}.gif`;
}
