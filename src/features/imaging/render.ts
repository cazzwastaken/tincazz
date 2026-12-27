import type { BubbleStyle, TailSide } from './args.js';
import { applyBubble, type BubbleShape } from './bubble.js';
import { applyCaption } from './caption.js';
import { limits } from './config.js';
import { type DecodeOptions, decodeFrames } from './decode.js';
import type { EffectValue } from './effect-params.js';
import {
  applyEffect,
  type EffectName,
  type EffectSampling,
  effectFrameWise,
  effectOutputPage,
  effectSampling,
  effectUpscales,
} from './effect-registry.js';
import { encodeGif, type GifTuning } from './encode.js';
import { ImagingError, messages } from './errors.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  halveFrames,
  sampleFrames,
} from './frames.js';
import { applyGreentext, greentextLayout, greentextPhotoBounds } from './greentext.js';
import { applyMeme } from './meme.js';
import { applyMotivate, motivateDecodeBudget, motivatePhotoWidth } from './motivate.js';
import { applyPetpet, type PetpetHand, petpetSize } from './petpet.js';
import {
  applyPipe,
  type PipeStep,
  pipeFrameCap,
  pipeFrameWise,
  pipePageWeight,
  pipeSampling,
  pipeUpscales,
} from './pipe.js';
import { applyTemplate, type TemplateOp, templateDecodeOptions } from './templates/ops.js';

export type ImageOperation =
  | { kind: 'bubble'; style: BubbleStyle; tail: TailSide; shape?: BubbleShape }
  | { kind: 'caption'; text: string }
  | { kind: 'greentext'; text: string }
  | { kind: 'gif' }
  /** `value` is the effect's parsed parameter; without one its default is used */
  | { kind: 'effect'; effect: EffectName; value?: EffectValue }
  /** effects of the registry applied one after the other (`pipe.ts`), 1 to `maxPipeSteps` */
  | { kind: 'pipe'; steps: readonly PipeStep[] }
  /** `bottom` may be empty */
  | { kind: 'motivate'; top: string; bottom: string }
  /** at least one of the two has text */
  | { kind: 'meme'; top: string; bottom: string }
  | { kind: 'petpet'; hand?: PetpetHand }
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

/** The time the last rung took, the base for predicting later rungs: its decode and op, its encode. */
export interface MeasuredCost {
  buildMs: number;
  encodeMs: number;
  /** the width it encoded at */
  width: number;
}

/**
 * Ms a rung is expected to take: its encode, plus a new decode and op when its width changes,
 * scaled like its bytes (by width squared, as the later rungs keep the first rung's frame count;
 * the encode halved for half the frames).
 */
export function predictRungMs(
  cost: MeasuredCost,
  rung: { width: number; halve?: boolean; rebuild: boolean },
): number {
  const scale = (rung.width / cost.width) ** 2;
  return (rung.rebuild ? cost.buildMs * scale : 0) + cost.encodeMs * scale * (rung.halve ? 0.5 : 1);
}

/** How much longer than predicted a rung may run (a busy host, a slower second encode). */
const timeSafety = 1.5;

/**
 * Whether a retry rung expected to take `next` ms should be skipped at `now`: a rung between the
 * first and the last is tried only if it and then the last rung (`end` ms) both finish by
 * `deadline`, each `timeSafety` times slower than predicted. A squeezed re-encode of the same
 * frames (`reencode`) saves only 0-6% (0% on pure noise, the source that misses the byte limit
 * most), so it is also skipped unless it ends within the first half of the render's time (`start`
 * to `deadline`): a slow first try goes on to a narrower rung instead.
 */
export function rungOutOfTime(times: {
  now: number;
  start: number;
  deadline: number;
  next: number;
  end: number;
  reencode?: boolean;
}): boolean {
  const { now, start, deadline, next, end, reencode = false } = times;
  if (now + timeSafety * (next + end) > deadline) return true;
  const halfway = start + (deadline - start) / 2;
  return reencode && now + timeSafety * next > halfway;
}

/**
 * From best quality to smallest output; the first step that fits the byte limit wins. After an
 * encode over the limit, rungs predicted to stay over it are skipped without decoding, and so are
 * rungs that would leave no time for the last one (see `timeSafety`).
 */
const ladder: readonly LadderStep[] = [
  { maxWidth: 512 },
  { maxWidth: 512, tuning: squeezed },
  { maxWidth: 384, tuning: squeezed },
  { maxWidth: 256, tuning: squeezed },
  { maxWidth: 256, tuning: squeezed, halve: true },
];

/**
 * Whether `op` maps each frame on its own, so frames can be dropped before it runs (an effect
 * says so with `frameWise` in its registry entry). Greentext sizes its page by the frame count;
 * petpet and the templates draw frames of their own.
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
      return effectFrameWise(op.effect);
    case 'pipe':
      return pipeFrameWise(op.steps);
    default:
      return false;
  }
}

/**
 * How much bigger than its source page a frame-wise op's page can be (a poster is up to 2.5
 * times its photo). A strip that stays within the budget even that much bigger needs no probe.
 */
const maxFrameWiseGrowth = 4;

/**
 * Applies `op` to decoded frames at a rung of `width`, making no more frames than `budget` allows
 * for its pages (the effects and templates that make or keep frames of their own read it).
 */
export async function applyOperation(
  frames: Frames,
  op: ImageOperation,
  width: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  switch (op.kind) {
    case 'bubble':
      return applyBubble(frames, { style: op.style, tail: op.tail, shape: op.shape }, signal);
    case 'caption':
      return applyCaption(frames, op.text, signal);
    case 'greentext':
      return applyGreentext(frames, op.text, width, signal, budget);
    case 'gif':
      return frames;
    case 'effect':
      return applyEffect(frames, op.effect, { value: op.value, signal, maxWidth: width, budget });
    case 'pipe':
      return applyPipe(frames, op.steps, { signal, maxWidth: width, budget });
    case 'motivate':
      return applyMotivate(frames, op.top, op.bottom, signal);
    case 'meme':
      return applyMeme(frames, op.top, op.bottom, signal);
    case 'petpet':
      return applyPetpet(frames, petpetSize(width), signal, op.hand);
    case 'template':
      return applyTemplate(frames, op.template, width, signal, budget);
  }
}

/** A transparent strip, for learning a frame-wise op's page size before decoding. */
function blankFrames(width: number, pageHeight: number, pages: number): Frames {
  return {
    data: Buffer.alloc(width * pageHeight * 4 * pages),
    width,
    pageHeight,
    pages,
    delay: Array.from({ length: pages }, () => 100),
    loop: 0,
  };
}

/** How the ladder samples a long animation for an effect or a pipe (`EffectSpec.sampling`). */
function opSampling(op: ImageOperation): EffectSampling | undefined {
  if (op.kind === 'effect') return effectSampling(op.effect);
  if (op.kind === 'pipe') return pipeSampling(op.steps);
  return undefined;
}

/**
 * The most frames a rung decodes for `op`, from `pages` source pages of the decoded size: as many
 * as its output can encode (`budgetFrames`), so the source is sampled once, at decode, and the ops
 * only work on frames the GIF keeps. A frame-wise op's page size is learnt by running it on a
 * blank strip of the decoded size (unless every page fits even four times bigger; a frame-wise
 * pipe keeps to the smallest cap of its steps, `pipeFrameCap`); an effect keeps its pages' size
 * (or makes them smaller) and may take more or fewer than it outputs (its `sampling`, a pipe's
 * from `pipeSampling`); petpet draws a square but decodes the whole page, so its decoded pages keep
 * to the budget; a template caps its own frames at decode. Every op keeps at most `budget.frames`.
 */
function decodeCap(
  op: ImageOperation,
  maxWidth: number,
  budget: FrameBudget,
  signal: AbortSignal | undefined,
): (width: number, pageHeight: number, pages: number) => number | Promise<number> {
  if (op.kind === 'pipe') {
    // Every step keeps to the budget, not only the last one (`pipeFrameCap`). As for a frame-wise
    // op, a frame-wise pipe on a strip that fits four times over needs no probe.
    const weight = pipePageWeight(op.steps.length);
    const probeless = pipeFrameWise(op.steps);
    return async (width, pageHeight, pages) => {
      if (
        probeless &&
        pages * width * pageHeight * weight * maxFrameWiseGrowth <= limits.encodePixels
      ) {
        return Math.min(pages, budget.frames);
      }
      const blank = blankFrames(width, pageHeight, 2);
      return pipeFrameCap(blank, op.steps, { signal, maxWidth, budget });
    };
  }
  if (frameWise(op)) {
    return async (width, pageHeight, pages) => {
      if (pages * width * pageHeight * maxFrameWiseGrowth <= limits.encodePixels) {
        return Math.min(pages, budget.frames);
      }
      const probe = await applyOperation(blankFrames(width, pageHeight, 2), op, maxWidth, signal);
      return budgetFrames(probe.width * probe.pageHeight, budget);
    };
  }
  if (op.kind === 'greentext') {
    // the post's page height comes from its text: lay it out (text only, no frame drawn) to learn it
    return async (width, pageHeight, pages) => {
      // every page fits even at the tallest post: no layout needed
      if (pages * maxWidth * limits.maxPageHeight <= limits.encodePixels) {
        return Math.min(pages, budget.frames);
      }
      const layout = await greentextLayout(op.text, maxWidth, { width, pageHeight }, signal);
      return budgetFrames(maxWidth * layout.pageHeight, budget);
    };
  }
  if (op.kind === 'effect') {
    const { frames } = effectSampling(op.effect);
    return (width, pageHeight) => {
      const page = effectOutputPage(op.effect, width, pageHeight, op.value, maxWidth);
      const fit = budgetFrames(page, budget);
      return frames ? frames(fit) : fit;
    };
  }
  if (op.kind === 'petpet') {
    return (width, pageHeight) => budgetFrames(width * pageHeight, budget);
  }
  return () => budget.frames;
}

/**
 * How a rung decodes the source for `op`: a greentext thumbnail, a poster's photo (narrower, so
 * the poster fits the rung), the petpet canvas, or the rung's width, keeping the frames `decodeCap`
 * allows. Overlays enlarge small images; a plain conversion and the retiming or cropping effects
 * keep their size.
 */
function decodeOptions(
  op: ImageOperation,
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
  sources?: number,
): DecodeOptions {
  const options = baseDecodeOptions(op, maxWidth, budget, signal);
  const own = options.maxFrames;
  const cap = decodeCap(op, maxWidth, budget, signal);
  // A pipe's steps can make frames of their own from fewer (`squish > spin` plays a short strip
  // twice), so a narrower rung decodes no more source frames than the first did: it then makes
  // the same frames from them, never more.
  const most = op.kind === 'pipe' && sources !== undefined ? sources : Number.POSITIVE_INFINITY;
  return {
    ...options,
    ...(opSampling(op)?.stops ? { stops: true } : {}),
    maxFrames: async (width, pageHeight, pages) =>
      Math.min(
        await cap(width, pageHeight, pages),
        own ? await own(width, pageHeight, pages) : pages,
        most,
      ),
  };
}

function baseDecodeOptions(
  op: ImageOperation,
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
): DecodeOptions {
  switch (op.kind) {
    case 'greentext':
      return { ...greentextPhotoBounds(maxWidth), signal };
    case 'gif':
      return { maxWidth, upscale: false, signal };
    case 'effect':
      return { maxWidth, upscale: effectUpscales(op.effect), signal };
    case 'pipe':
      return { maxWidth, upscale: pipeUpscales(op.steps), signal };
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
      return templateDecodeOptions(op.template, maxWidth, budget, signal);
    default:
      return { maxWidth, upscale: true, signal };
  }
}

/**
 * The frames a ladder rung of `maxWidth` encodes for `op`: the source decoded for the rung (only
 * the frames `budget` allows, see `decodeCap`) with the op applied.
 */
export async function renderRung(
  input: Buffer,
  op: ImageOperation,
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
): Promise<Frames> {
  return (await buildRung(input, op, maxWidth, budget, signal)).frames;
}

/**
 * `renderRung`, also saying how many source frames it decoded. `sources` is what the ladder's
 * first rung decoded: a pipe decodes no more on a narrower rung (see `decodeOptions`).
 */
export async function buildRung(
  input: Buffer,
  op: ImageOperation,
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
  sources?: number,
): Promise<{ frames: Frames; decoded: number }> {
  // The decoded strip is only an argument of a callback that returns at once, never a local held
  // across an await, so a pipe's later steps can let it go (V8 keeps a suspended function's locals).
  let decoded = 0;
  const frames = await decodeFrames(
    input,
    decodeOptions(op, maxWidth, budget, signal, sources),
  ).then((strip) => {
    decoded = strip.pages;
    return applyOperation(strip, op, maxWidth, signal, budget);
  });
  return { frames, decoded };
}

/**
 * Decode, apply the operation and encode, walking the size ladder until the GIF fits `maxBytes`.
 * Only the current width's processed frames are kept. Cancellation stops at processing boundaries
 * instead of running the whole ladder. Steps keep their index even when earlier ones are skipped.
 *
 * The first rung that encodes sets the frame count (`FrameBudget`): every later rung keeps at most
 * as many frames, so it encodes fewer pixels (pages of a narrower rung are smaller) and the byte
 * prediction by width holds. With a `deadline` (`now()` ms, the job's), a retry rung is also
 * skipped when its predicted time would not fit (`predictRungMs`, `rungOutOfTime`), so a slow first
 * try goes on to a cheaper rung instead of timing out; the first and last rungs are always tried.
 * Each encode stops at the deadline.
 */
export async function renderImage(
  input: Buffer,
  op: ImageOperation,
  options: {
    maxBytes?: number;
    signal?: AbortSignal;
    deadline?: number;
    now?: () => number;
  } = {},
): Promise<RenderResult> {
  const { signal, deadline } = options;
  const now = options.now ?? (() => performance.now());
  const start = now();
  const maxBytes = options.maxBytes ?? limits.outputBytes;
  let frames: Frames | undefined;
  let frameMaxWidth = 0;
  let encodedWidth = 0;
  let measured: MeasuredEncode | undefined;
  let measuredMaxWidth = 0;
  let cost: MeasuredCost | undefined;
  let budget = fullBudget;
  // The source frames the first rung that encodes decoded, a pipe's most on the later ones
  // (`buildRung`).
  let sources: number | undefined;
  let decoded = 0;
  // A thumbnail decode (greentext) or an upscaling one makes an output that follows the rung.
  const probe = baseDecodeOptions(op, limits.maxWidth);
  const scales = probe.upscale !== false;
  const last = ladder.at(-1);
  for (const [step, rung] of ladder.entries()) {
    // Measure the encoded canvas, not the thumbnail on a greentext post.
    const width = measured
      ? rungOutputWidth(rung.maxWidth, measured, measuredMaxWidth, scales)
      : rung.maxWidth;
    if (measured && rungPredictedOver(measured, { width, halve: rung.halve }, maxBytes)) continue;
    if (cost && deadline !== undefined && last && rung !== last) {
      const rebuild = rung.maxWidth !== frameMaxWidth;
      const next = predictRungMs(cost, { width, halve: rung.halve, rebuild });
      const lastWidth = measured
        ? rungOutputWidth(last.maxWidth, measured, measuredMaxWidth, scales)
        : last.maxWidth;
      // The last rung builds its frames again only if this one leaves another width's frames.
      const end = predictRungMs(cost, {
        width: lastWidth,
        halve: last.halve,
        rebuild: rung.maxWidth !== last.maxWidth,
      });
      const reencode = !rebuild && !rung.halve;
      if (rungOutOfTime({ now: now(), start, deadline, next, end, reencode })) continue;
    }
    let buildMs: number | undefined;
    if (rung.maxWidth !== frameMaxWidth) {
      frames = undefined; // drop the previous width's buffers before building the next
      const started = now();
      ({ frames, decoded } = await buildRung(input, op, rung.maxWidth, budget, signal, sources));
      buildMs = now() - started;
      frameMaxWidth = rung.maxWidth;
      // A narrow source can land on the width it already encoded at. Skip the rung unless
      // it halves the frames.
      if (frames.width === encodedWidth && !rung.halve) continue;
    }
    if (frames === undefined) continue;
    signal?.throwIfAborted();
    const halved = rung.halve ? halveFrames(frames) : frames;
    // The ops keep to the budget; an op whose pages grow past what it decoded for (greentext's
    // post, a turned frame) is sampled down here, evenly.
    const current = sampleFrames(halved, budgetFrames(halved.width * halved.pageHeight, budget));
    // Each rung that encodes caps the frames of the ones after it, not only the first: a pipe's
    // early steps can fit more frames on a narrower page than the last rung kept
    // (`bounce > circle > bounce` on a tall still: 18, 11, then 16 frames).
    sources ??= decoded;
    if (budget === fullBudget || current.pages < budget.frames) budget = { frames: current.pages };
    const started = now();
    const gif = await encodeGif(
      current,
      rung.tuning,
      deadline === undefined ? undefined : deadline - started,
    );
    signal?.throwIfAborted();
    // A rung that reused the frames keeps the build time measured with them.
    cost = {
      buildMs: buildMs ?? cost?.buildMs ?? 0,
      encodeMs: now() - started,
      width: current.width,
    };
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
