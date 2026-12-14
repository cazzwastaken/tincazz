import type { BubbleStyle, TailSide } from './args.js';
import { applyBubble, type BubbleShape } from './bubble.js';
import { applyCaption } from './caption.js';
import { limits } from './config.js';
import { type DecodeOptions, decodeFrames } from './decode.js';
import type { EffectValue } from './effect-params.js';
import { applyEffect, type EffectName, effectUpscales } from './effect-registry.js';
import { encodeGif, type GifTuning } from './encode.js';
import { ImagingError, messages } from './errors.js';
import { type Frames, halveFrames, keptPage } from './frames.js';
import { applyGreentext, greentextPhotoBounds } from './greentext.js';
import { applyMeme } from './meme.js';
import { applyMotivate, motivateDecodeBudget, motivatePhotoWidth } from './motivate.js';
import { applyPetpet, petpetSize } from './petpet.js';
import { applyTemplate, type TemplateOp, templateDecodeOptions } from './templates/ops.js';

export type ImageOperation =
  | { kind: 'bubble'; style: BubbleStyle; tail: TailSide; shape?: BubbleShape }
  | { kind: 'caption'; text: string }
  | { kind: 'greentext'; text: string }
  | { kind: 'gif' }
  /** `value` is the effect's parsed parameter; without one its default is used */
  | { kind: 'effect'; effect: EffectName; value?: EffectValue }
  /** `bottom` may be empty */
  | { kind: 'motivate'; top: string; bottom: string }
  /** at least one of the two has text */
  | { kind: 'meme'; top: string; bottom: string }
  | { kind: 'petpet' }
  /** an avatar template (`templates/`): triggered, wanted, jail, rip, watermark, frame */
  | { kind: 'template'; template: TemplateOp };

export interface RenderResult {
  gif: Buffer;
  width: number;
  pages: number;
  /** index of the ladder step that produced the result */
  step: number;
}

interface LadderStep {
  maxWidth: number;
  tuning?: GifTuning;
  halve?: boolean;
}

/**
 * Retry rungs drop dithering and keep pixels that barely change between frames: much smaller, and
 * cheap enough to fit the job timeout after a failed try.
 */
const squeezed: GifTuning = { dither: 0, interFrameMaxError: 32, effort: 4 };

/** Predictions may be this much too high before a rung is skipped (squeezing shrinks it more). */
const predictionSafety = 0.9;

/**
 * Output width expected at a rung of `maxWidth`, from an encode `measured` at a rung of
 * `measuredMaxWidth`. An op that enlarges its source (`scales`) has an output that shrinks with
 * the rung, even when it is narrower than the rung (petpet's canvas is half of it, a circle is the
 * short side), so its width is scaled in proportion. A plain conversion keeps a narrow source's
 * width. Too low is safe (the rung is decoded, not skipped); too high would skip rungs that fit.
 */
export function rungOutputWidth(
  maxWidth: number,
  measured: MeasuredEncode,
  measuredMaxWidth: number,
  scales: boolean,
): number {
  if (!scales) return Math.min(maxWidth, measured.width);
  return Math.min(
    maxWidth,
    measured.width,
    Math.max(1, Math.floor((measured.width * maxWidth) / measuredMaxWidth)),
  );
}

/** Size of an encode that went over the limit, the base for predicting later rungs. */
export interface MeasuredEncode {
  bytes: number;
  width: number;
}

/** Bytes a rung is expected to produce: scaled by its width squared and halved for half the frames. */
export function predictRungBytes(
  measured: MeasuredEncode,
  rung: { width: number; halve?: boolean },
): number {
  return measured.bytes * (rung.width / measured.width) ** 2 * (rung.halve ? 0.5 : 1);
}

/** Whether a rung is still over `maxBytes` even if its prediction is 10% too high. */
export function rungPredictedOver(
  measured: MeasuredEncode,
  rung: { width: number; halve?: boolean },
  maxBytes: number,
): boolean {
  return predictRungBytes(measured, rung) * predictionSafety > maxBytes;
}

/**
 * Every how many frames of a strip of `pages` frames of `pagePixels` pixels one is kept so they
 * fit `limits.encodePixels`: 1 keeps them all. A whole stride keeps the motion even (a looping
 * spin shows no hitch); a single frame over the budget is kept.
 */
export function encodeStride(pages: number, pagePixels: number): number {
  let stride = Math.max(1, Math.ceil((pages * pagePixels) / limits.encodePixels));
  while (stride < pages && Math.ceil(pages / stride) * pagePixels > limits.encodePixels) stride++;
  return Math.min(stride, Math.max(1, pages));
}

/**
 * One frame in `stride` (`keptPage`: the first of each group, but an animation that stops still
 * ends on its last frame), each taking the delays of its group: it plays as long.
 */
export function keepEvery(frames: Frames, stride: number): Frames {
  if (stride <= 1) return frames;
  const bytes = frames.width * frames.pageHeight * 4;
  const pages = Math.ceil(frames.pages / stride);
  const data = Buffer.alloc(bytes * pages);
  const delay: number[] = [];
  for (let page = 0; page < pages; page++) {
    const first = page * stride;
    const source = keptPage(frames, first, stride);
    frames.data.copy(data, page * bytes, source * bytes, (source + 1) * bytes);
    delay.push(frames.delay.slice(first, first + stride).reduce((sum, d) => sum + d, 0));
  }
  return { ...frames, data, pages, delay };
}

/** The first `count` pages of a strip, sharing its memory. */
function firstPages(frames: Frames, count: number): Frames {
  const pages = Math.min(count, frames.pages);
  const bytes = frames.width * frames.pageHeight * 4;
  return {
    ...frames,
    data: frames.data.subarray(0, pages * bytes),
    pages,
    delay: frames.delay.slice(0, pages),
  };
}

/**
 * From best quality to smallest output; the first step that fits the byte limit wins. After an
 * encode over the limit, rungs predicted to stay over it are skipped without decoding.
 */
const ladder: readonly LadderStep[] = [
  { maxWidth: 512 },
  { maxWidth: 512, tuning: squeezed },
  { maxWidth: 384, tuning: squeezed },
  { maxWidth: 256, tuning: squeezed },
  { maxWidth: 256, tuning: squeezed, halve: true },
];

/**
 * Effects whose every output frame comes from the same source frame alone, at one size for all,
 * with the delays and loop kept: dropping frames before them gives the same bytes as after, so
 * the encode stride runs first and the effect only works on the frames kept. Effects that move,
 * retime, reorder or read one frame for all (uncaption) drop frames at encode instead, as does
 * any effect not listed (a new one too, until it is added here and passes the test that checks
 * this in `test/imaging-render.test.ts`).
 */
const frameWiseEffects: ReadonlySet<EffectName> = new Set<EffectName>([
  'deepfry',
  'jpeg',
  'pixelate',
  'blur',
  'haah',
  'waaw',
  'hooh',
  'woow',
  'invert',
  'greyscale',
  'tint',
  'circle',
]);

/**
 * Whether `op` maps each frame on its own (see `frameWiseEffects`), so frames can be dropped
 * before it runs. Greentext sizes its page by the frame count; petpet and the templates draw
 * frames of their own.
 */
export function frameWise(op: ImageOperation): boolean {
  switch (op.kind) {
    case 'gif':
    case 'bubble':
    case 'caption':
    case 'meme':
    case 'motivate':
      return true;
    case 'effect':
      return frameWiseEffects.has(op.effect);
    default:
      return false;
  }
}

/**
 * How much bigger than its source page a frame-wise op's page can be (a poster is up to 2.5
 * times its photo). A strip that stays within the budget even that much bigger needs no probe.
 */
const maxFrameWiseGrowth = 4;

/** Applies `op` to decoded frames at a rung of `width`. */
export async function applyOperation(
  frames: Frames,
  op: ImageOperation,
  width: number,
  signal?: AbortSignal,
): Promise<Frames> {
  switch (op.kind) {
    case 'bubble':
      return applyBubble(frames, { style: op.style, tail: op.tail, shape: op.shape });
    case 'caption':
      return applyCaption(frames, op.text);
    case 'greentext':
      return applyGreentext(frames, op.text, width, signal);
    case 'gif':
      return frames;
    case 'effect':
      return applyEffect(frames, op.effect, { value: op.value, signal, maxWidth: width });
    case 'motivate':
      return applyMotivate(frames, op.top, op.bottom, signal);
    case 'meme':
      return applyMeme(frames, op.top, op.bottom, signal);
    case 'petpet':
      return applyPetpet(frames, petpetSize(width), signal);
    case 'template':
      return applyTemplate(frames, op.template, width, signal);
  }
}

/**
 * How a rung decodes the source for `op`: a greentext thumbnail, a poster's photo (narrower, so
 * the poster fits the rung), the petpet canvas, or the rung's width. Overlays enlarge small images;
 * a plain conversion and the retiming or cropping effects keep their size.
 */
function decodeOptions(op: ImageOperation, maxWidth: number, signal?: AbortSignal): DecodeOptions {
  switch (op.kind) {
    case 'greentext':
      return { ...greentextPhotoBounds(maxWidth), signal };
    case 'gif':
      return { maxWidth, upscale: false, signal };
    case 'effect':
      return { maxWidth, upscale: effectUpscales(op.effect), signal };
    case 'motivate':
      return {
        maxWidth: motivatePhotoWidth(maxWidth),
        upscale: true,
        budget: motivateDecodeBudget,
        signal,
      };
    case 'petpet':
      return { maxWidth: petpetSize(maxWidth), upscale: true, signal };
    case 'template':
      return templateDecodeOptions(op.template, maxWidth, signal);
    default:
      return { maxWidth, upscale: true, signal };
  }
}

/**
 * Decode, apply the operation and encode, walking the size ladder until the GIF fits `maxBytes`.
 * Only the current width's processed frames are kept. Cancellation stops at processing boundaries
 * instead of running the whole ladder. Steps keep their index even when earlier ones are skipped.
 */
export async function renderImage(
  input: Buffer,
  op: ImageOperation,
  options: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<RenderResult> {
  const { signal } = options;
  const maxBytes = options.maxBytes ?? limits.outputBytes;
  let frames: Frames | undefined;
  let frameMaxWidth = 0;
  let encodedWidth = 0;
  let measured: MeasuredEncode | undefined;
  let measuredMaxWidth = 0;
  // The encode budget, set by the first rung and kept down the ladder, so every later rung
  // encodes fewer pixels and the predictions by width hold. A frame-wise op gets it before it
  // runs (`thinned`), learnt from its first two frames; any other op at encode.
  let stride = 0;
  let thinned = false;
  const wise = frameWise(op);
  // A thumbnail decode (greentext) or an upscaling one makes an output that follows the rung.
  const probe = decodeOptions(op, limits.maxWidth);
  const scales = probe.upscale !== false;
  for (const [step, rung] of ladder.entries()) {
    // Measure the encoded canvas, not the thumbnail on a greentext post.
    const width = measured
      ? rungOutputWidth(rung.maxWidth, measured, measuredMaxWidth, scales)
      : rung.maxWidth;
    if (measured && rungPredictedOver(measured, { width, halve: rung.halve }, maxBytes)) continue;
    if (rung.maxWidth !== frameMaxWidth) {
      frames = undefined; // drop the previous width's buffers before building the next
      let decoded = await decodeFrames(input, decodeOptions(op, rung.maxWidth, signal));
      thinned = false;
      if (wise && decoded.pages > 1) {
        const pixels = decoded.pages * decoded.width * decoded.pageHeight;
        if (stride === 0 && pixels * maxFrameWiseGrowth > limits.encodePixels) {
          const probe = await applyOperation(firstPages(decoded, 2), op, rung.maxWidth, signal);
          stride = encodeStride(decoded.pages, probe.width * probe.pageHeight);
        }
        if (stride > 1) {
          decoded = keepEvery(decoded, stride);
          thinned = true;
        }
      }
      // A narrow source can land on the width it already encoded at. Skip the rung unless
      // it halves the frames.
      frames = await applyOperation(decoded, op, rung.maxWidth, signal);
      frameMaxWidth = rung.maxWidth;
      if (frames.width === encodedWidth && !rung.halve) continue;
    }
    if (frames === undefined) continue;
    signal?.throwIfAborted();
    const halved = rung.halve ? halveFrames(frames) : frames;
    stride ||= encodeStride(halved.pages, halved.width * halved.pageHeight);
    const current = thinned ? halved : keepEvery(halved, stride);
    const gif = await encodeGif(current, rung.tuning);
    signal?.throwIfAborted();
    encodedWidth = current.width;
    if (gif.length <= maxBytes) {
      return { gif, width: current.width, pages: current.pages, step };
    }
    measured = { bytes: gif.length, width: current.width };
    measuredMaxWidth = rung.maxWidth;
  }
  signal?.throwIfAborted();
  throw new ImagingError(messages.outputTooBig);
}
