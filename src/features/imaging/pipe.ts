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
import { ImagingError, messages } from './errors.js';
import { budgetFrames, type FrameBudget, type Frames, sampleFrames } from './frames.js';
import { takeTurn } from './raster.js';

// A pipe chains effects of the registry into one image job (`/pipe`, `?pipe`): the source is
// decoded once and each effect's `apply` runs on what the one before it made, under the job's one
// deadline and frame budget. Parsing the chain is in `pipe-args.ts`.

/** One effect of a pipe, with its parsed value (the effect's default when none was given). */
export interface PipeStep {
  effect: EffectName;
  value?: EffectValue;
}

/** The most effects one pipe chains (the same effect may come more than once). */
export const maxPipeSteps = 5;

/** The most steps a pipe runs at the whole frame budget. */
const fullBudgetSteps = 2;

/**
 * How much each step past `fullBudgetSteps` adds to the pixels a pipe's page counts for in the
 * frame budget. Five heavy steps (`swirl 10` five times) did a single effect's work five times
 * over before the encode: 12.6 s for 30 frames of 512 x 512 on one core, 16.5 s when the first
 * try missed the byte limit, so a core a third slower ran out of the job's time; three, at 30
 * frames, took 10.2 s and 13.4 s. At 0.18 a step from the third, three steps keep 25 frames of
 * 512 x 512 instead of 30, four keep 22 and five 19, and the slowest first try (two to five
 * `swirl 10`) takes 8.2-8.6 s.
 */
const extraStepCost = 0.18;

/** How many times its pixels a page of a pipe of `steps` counts for in the frame budget. */
export function pipePageWeight(steps: number): number {
  return 1 + extraStepCost * Math.max(0, steps - fullBudgetSteps);
}

/**
 * The frames a page of `pagePixels` may keep in a pipe of `steps` (`budgetFrames`, the page
 * weighed by `pipePageWeight`): all `budgetFrames` allows up to two steps, fewer past them.
 */
export function pipeBudgetFrames(
  pagePixels: number,
  steps: readonly PipeStep[],
  budget: FrameBudget,
): number {
  return budgetFrames(pagePixels * pipePageWeight(steps.length), budget);
}

/**
 * Whether a pipe maps each frame on its own (`frameWise`): only when every step does, so frames
 * can be dropped before it runs.
 */
export function pipeFrameWise(steps: readonly PipeStep[]): boolean {
  return steps.every((step) => effectFrameWise(step.effect));
}

/** Whether the decoder enlarges a small source for the pipe: when any step would. */
export function pipeUpscales(steps: readonly PipeStep[]): boolean {
  return steps.some((step) => effectUpscales(step.effect));
}

/**
 * How the size ladder samples a long animation for the pipe (see `EffectSpec.sampling`): the
 * steps before the first one that is not frame-wise keep every frame they are given, so that step
 * says how many source frames fit (`boomerang` takes about half); a later one samples what it is
 * given itself. It is sampled as an animation that stops when any step says so (`freeze`,
 * `reverse`, `boomerang`), so the last page is kept for it.
 */
export function pipeSampling(steps: readonly PipeStep[]): EffectSampling {
  const first = steps.find((step) => !effectFrameWise(step.effect));
  const frames = first ? effectSampling(first.effect).frames : undefined;
  const stops = steps.some((step) => effectSampling(step.effect).stops);
  return { ...(frames ? { frames } : {}), ...(stops ? { stops } : {}) };
}

/** An effect's own error, as a step of a pipe: which step it was, and how to fix a still. */
export function pipeStepError(index: number, step: PipeStep, message: string): string {
  const hint =
    message === messages.notAnimated
      ? ' Put a moving effect like `spin` before it, or use a GIF.'
      : '';
  return `Step ${index + 1} (\`${step.effect}\`): ${message}${hint}`;
}

/**
 * Applies the steps in order, each to what the one before it made, with the same `signal` and
 * rung width (`maxWidth`). A step that makes frames (a still set moving) hands them on, so a later
 * step sees an animation. Up to two steps each get the frame `budget` itself; past them a step
 * may make no more frames than its output page keeps in the pipe (`stepBudget`). After each
 * step the strip is kept to the frames its pages may have (`pipeBudgetFrames`, sampled evenly as
 * the encode would), so a step that grows its pages after an earlier one made frames (`rotate`)
 * never hands on more than the budget. The event loop gets a turn and `signal` a check between
 * steps. An effect's `ImagingError` names its step (`pipeStepError`); anything else is passed on
 * as it was thrown. `observe` sees each step's output (the decode probe of a frame-wise pipe).
 * `whole` is the pipe `steps` belong to, for its budget (`pipeFrameCap` runs the first few).
 */
export function applyPipe(
  frames: Frames,
  steps: readonly PipeStep[],
  options: { signal?: AbortSignal; maxWidth: number; budget: FrameBudget },
  observe?: (output: Frames) => void,
  whole: readonly PipeStep[] = steps,
): Promise<Frames> {
  // Not async itself: the strip goes on in a holder, so no argument of a running function keeps
  // the decoded source alive through the later steps (a strip of 512 x 512 x 30 is 31 MB).
  return runSteps({ current: frames }, steps, options, observe, whole);
}

async function runSteps(
  strip: { current: Frames },
  steps: readonly PipeStep[],
  options: { signal?: AbortSignal; maxWidth: number; budget: FrameBudget },
  observe: ((output: Frames) => void) | undefined,
  whole: readonly PipeStep[],
): Promise<Frames> {
  const { signal, maxWidth, budget } = options;
  const weighed = pipePageWeight(whole.length) > 1;
  for (const [index, step] of steps.entries()) {
    if (index > 0) {
      await takeTurn();
      signal?.throwIfAborted();
    }
    // No local holds a strip across an await: the holder's is the only reference left.
    const context = {
      value: step.value,
      signal,
      maxWidth,
      budget: weighed ? stepBudget(strip.current, step, whole, maxWidth, budget) : budget,
    };
    try {
      strip.current = await applyEffect(strip.current, step.effect, context);
    } catch (error) {
      if (error instanceof ImagingError && !signal?.aborted) {
        throw new ImagingError(pipeStepError(index, step, error.message));
      }
      throw error;
    }
    const { width, pageHeight } = strip.current;
    strip.current = sampleFrames(
      strip.current,
      pipeBudgetFrames(width * pageHeight, whole, budget),
    );
    observe?.(strip.current);
  }
  return strip.current;
}

/**
 * The frame budget of `step` in a pipe of more than two steps (`whole`): the frames its output
 * page (`effectOutputPage`) keeps in the pipe (`pipeBudgetFrames`), so a step that makes or picks
 * frames makes only those the pipe keeps.
 */
function stepBudget(
  input: Frames,
  step: PipeStep,
  whole: readonly PipeStep[],
  maxWidth: number,
  budget: FrameBudget,
): FrameBudget {
  const output = effectOutputPage(step.effect, input.width, input.pageHeight, step.value, maxWidth);
  return { frames: pipeBudgetFrames(output, whole, budget) };
}

/**
 * The most frames a pipe decodes from `blank`, a transparent two-frame strip of the decoded page
 * size, so that no step works on more frames than its output can encode (`pipeBudgetFrames`): the
 * frame-wise steps before the first one that is not (all of them in a frame-wise pipe) are run on
 * the blank strip to learn their pages, and keep to the fewest frames any of their pages allows
 * (`deepfry > squish` decodes what deepfry's full pages may keep, not twice that for squish's).
 * The first step that is not frame-wise then takes what fits the pages it makes of those
 * (`effectOutputPage`: `rotate` turns them into bigger ones), through its `sampling` (`squish >
 * spin` decodes what fits squish's narrower pages). One step decodes what the effect alone would.
 */
export async function pipeFrameCap(
  blank: Frames,
  steps: readonly PipeStep[],
  options: { signal?: AbortSignal; maxWidth: number; budget: FrameBudget },
): Promise<number> {
  const { budget } = options;
  const first = steps.findIndex((step) => !effectFrameWise(step.effect));
  const before = first < 0 ? steps : steps.slice(0, first);
  let cap = budget.frames;
  let page: Frames = blank;
  if (before.length > 0) {
    await applyPipe(
      blank,
      before,
      options,
      (output) => {
        page = output;
        cap = Math.min(cap, pipeBudgetFrames(output.width * output.pageHeight, steps, budget));
      },
      steps,
    );
  }
  const step = steps[first];
  if (!step) return cap;
  const output = effectOutputPage(
    step.effect,
    page.width,
    page.pageHeight,
    step.value,
    options.maxWidth,
  );
  const fit = pipeBudgetFrames(output, steps, budget);
  const { frames } = effectSampling(step.effect);
  return Math.min(cap, frames ? frames(fit) : fit);
}
