import { choiceSeparator, parseEffectValue, shownInput } from './effect-params.js';
import {
  type EffectName,
  effectInfo,
  effectParam,
  isEffectName,
  resolveEffectName,
} from './effect-registry.js';
import { maxPipeSteps, type PipeStep } from './pipe.js';

// The text of a pipe: effects of the registry with their values, between separators
// (`deepfry > swirl 5 > tint blue`). `/pipe`'s `effects` option, `?pipe` (after its sources are
// taken out, `parsePipeArgs` in `args.ts`) and `/pipe`'s autocomplete all read it here.

/** Written between the steps of a pipe. */
export const pipeSeparator = '>';

/**
 * What separates steps: `>`, and `|` or `,` for whoever types those. No effect name, label or
 * value has one of them (`test/fuzz-imaging-pipe.test.ts` checks).
 */
const separators = /[>|,]/;

/** A step's text as `pipeText` writes it: its name, then its value (`swirl 5`, `tint blue`). */
export interface ParsedStep {
  step: PipeStep;
  text: string;
}

/** The text of each step, trimmed, empty ones kept (a pipe that ends with `>` ends with one). */
export function pipeSegments(text: string): string[] {
  return text.split(separators).map((segment) => segment.trim());
}

/** The steps' texts joined by the separator: `deepfry > swirl 5`. */
export function pipeText(steps: readonly string[]): string {
  return steps.join(` ${pipeSeparator} `);
}

/**
 * The effect `text` names exactly: its name or its label, in any case. Unlike `/effect`, a choice
 * name as shown (`Swirl · Warp`) is not read, as the words after its separator would be dropped.
 */
function effectNamed(text: string): EffectName | undefined {
  return text.includes(choiceSeparator.trim()) ? undefined : resolveEffectName(text);
}

/**
 * Parses one step (`index` from 0, for the error): an effect's name or label, alone or followed
 * by one value for its parameter (`swirl 5`, `Hue shift 90`). Errors are whole sentences naming
 * the step.
 */
export function parsePipeStep(segment: string, index: number): ParsedStep | { error: string } {
  const where = `Step ${index + 1}`;
  const words = segment.split(/\s+/).filter((word) => word.length > 0);
  const whole = effectNamed(words.join(' '));
  if (whole) return { step: { effect: whole }, text: whole };
  const last = words.at(-1) ?? '';
  const named = words.length > 1 ? effectNamed(words.slice(0, -1).join(' ')) : undefined;
  const joined = words.slice(1).some((word) => isEffectName(word.toLowerCase()));
  if (joined && (named || effectNamed(words[0] ?? ''))) {
    return {
      error: `${where}: \`${shownInput(segment)}\` is more than one effect. Put a \`${pipeSeparator}\` between them.`,
    };
  }
  if (!named) {
    return { error: `${where}: there is no effect called \`${shownInput(segment)}\`.` };
  }
  const param = effectParam(named);
  if (!param) {
    return {
      error: `${where}: ${effectInfo[named].label} takes no value, so leave out \`${shownInput(last)}\`.`,
    };
  }
  const parsed = parseEffectValue(param, last);
  if ('error' in parsed) return { error: `${where} (\`${named}\`): ${parsed.error}` };
  const value = parsed.value.kind === 'integer' ? String(parsed.value.amount) : last.toLowerCase();
  return { step: { effect: named, value: parsed.value }, text: `${named} ${value}` };
}

/**
 * Parses a pipe's text: 1 to `maxPipeSteps` steps between separators (`>`, `|` or `,`; empty steps,
 * like a trailing `>`, are left out), each as `parsePipeStep` reads it. The same effect may come
 * more than once. `text` is the pipe as `pipeText` writes it. Errors are whole sentences.
 */
export function parsePipeChain(
  input: string,
): { steps: PipeStep[]; text: string } | { error: string } {
  const segments = pipeSegments(input).filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return { error: `Name at least one effect, like \`deepfry ${pipeSeparator} swirl 5\`.` };
  }
  if (segments.length > maxPipeSteps) {
    return {
      error: `A pipe takes at most ${maxPipeSteps} effects, and that one has ${segments.length}.`,
    };
  }
  const steps: PipeStep[] = [];
  const texts: string[] = [];
  for (const [index, segment] of segments.entries()) {
    const parsed = parsePipeStep(segment, index);
    if ('error' in parsed) return parsed;
    steps.push(parsed.step);
    texts.push(parsed.text);
  }
  return { steps, text: pipeText(texts) };
}
