import { choiceSeparator, parseEffectValue, shownInput } from './effect-params.js';
import {
  type EffectName,
  effectInfo,
  effectNames,
  effectParam,
  resolveEffectName,
} from './effect-registry.js';
import { maxPipeSteps, type PipeStep } from './pipe.js';

// The text of a pipe: effects of the registry with their values, between separators
// (`deepfry > swirl 5 > tint blue`). `/pipe`'s `effects` option, `?pipe` (after its sources are
// taken out, `parsePipeArgs` in `args.ts`) and `/pipe`'s autocomplete all read it here.

/** Written between the steps of a pipe. */
export const pipeSeparator = '>';

/**
 * What separates steps: `>`, and for whoever types those an arrow (`->`, `=>`, `→`, fullwidth
 * `＞`), `|` or `,`. No effect name, label or value has one of them
 * (`test/fuzz-imaging-pipe.test.ts` checks); a negative value's `-` is one only before a `>`.
 */
export const pipeSeparators = /->|=>|[>|,→＞]/;

/** A step's text as `pipeText` writes it: its name, then its value (`swirl 5`, `tint blue`). */
export interface ParsedStep {
  step: PipeStep;
  text: string;
}

/** The text of each step, trimmed, empty ones kept (a pipe that ends with `>` ends with one). */
export function pipeSegments(text: string): string[] {
  return text.split(pipeSeparators).map((segment) => segment.trim());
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

/** The most words an effect's name or label has (`Haah (mirror left)`: three). */
const longestName = Math.max(
  ...effectNames.flatMap((name) => [name, effectInfo[name].label]).map((t) => t.split(' ').length),
);

/**
 * The effect the first of `words` name, read from the most of them that do (`Hue shift 90`: the
 * first two), and how many that is.
 */
function leadingEffect(
  words: readonly string[],
): { effect: EffectName; count: number } | undefined {
  for (let count = Math.min(words.length, longestName); count > 0; count--) {
    const effect = effectNamed(words.slice(0, count).join(' '));
    if (effect) return { effect, count };
  }
  return undefined;
}

/**
 * Parses one step (`index` from 0, for the error): an effect's name or label, alone or followed
 * by one value for its parameter (`swirl 5`, `Hue shift 90`). Errors are whole sentences naming
 * the step: an unknown effect, two effects with no separator between them, a value for an effect
 * that takes none, more than one value, or a value that does not parse.
 */
export function parsePipeStep(segment: string, index: number): ParsedStep | { error: string } {
  const where = `Step ${index + 1}`;
  const words = segment.split(/\s+/).filter((word) => word.length > 0);
  // A choice name as `/effect` shows it (`Swirl · Warp`) is not read: the words after its
  // separator would be dropped.
  const lead = segment.includes(choiceSeparator.trim()) ? undefined : leadingEffect(words);
  if (!lead) return { error: `${where}: there is no effect called \`${shownInput(segment)}\`.` };
  const { effect } = lead;
  const rest = words.slice(lead.count);
  if (rest.length === 0) return { step: { effect }, text: effect };
  const typed = rest.join(' ');
  const param = effectParam(effect);
  const parsed = param && rest.length === 1 ? parseEffectValue(param, typed) : undefined;
  if (parsed && !('error' in parsed)) {
    const value =
      parsed.value.kind === 'integer' ? String(parsed.value.amount) : typed.toLowerCase();
    return { step: { effect, value: parsed.value }, text: `${effect} ${value}` };
  }
  if (rest.some((_, at) => leadingEffect(rest.slice(at)))) {
    return {
      error: `${where}: \`${shownInput(segment)}\` is more than one effect. Put a \`${pipeSeparator}\` between them.`,
    };
  }
  if (!param) {
    return {
      error: `${where}: ${effectInfo[effect].label} takes no value, so leave out \`${shownInput(typed)}\`.`,
    };
  }
  if (parsed) return { error: `${where} (\`${effect}\`): ${parsed.error}` };
  return {
    error: `${where} (\`${effect}\`): ${effectInfo[effect].label} takes one value, not \`${shownInput(typed)}\`.`,
  };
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
