import { choiceSeparator, paramSuggestions, type ValueChoice } from './effect-params.js';
import {
  type EffectName,
  effectFamilies,
  effectNames,
  effectParam,
  effectRegistry,
  resolveEffectName,
} from './effect-registry.js';
import { maxPipeSteps } from './pipe.js';
import { parsePipeStep, pipeSegments, pipeSeparator, pipeText } from './pipe-args.js';

/** The most choices Discord takes in one autocomplete answer. */
const maxChoices = 25;
/** The longest name or value of an autocomplete choice. */
const maxChoiceLength = 100;

/** An effect as an autocomplete choice: its label and family, e.g. `Deep fry · Filter`. */
export function effectChoice(name: EffectName): ValueChoice {
  const { label, family } = effectRegistry[name];
  return { name: `${label}${choiceSeparator}${effectFamilies[family]}`, value: name };
}

/**
 * The favourites offered when nothing is typed: with this many effects, the first 25 in registry
 * order would leave whole families out. At most 25 (with room for a family none of them covers).
 */
const popularPicks: readonly EffectName[] = [
  'deepfry',
  'jpeg',
  'pixelate',
  'blur',
  'glitch',
  'haah',
  'woow',
  'invert',
  'tint',
  'hue',
  'rainbow',
  'circle',
  'uncaption',
  'tile',
  'stretch',
  'magik',
  'bulge',
  'spin',
  'shake',
  'zoom',
  'bounce',
  'reverse',
  'speed',
  'boomerang',
];

/**
 * The effects listed when nothing is typed, in the order of `names`: the hand-picked `picks`, plus
 * the first effect of any family none of them covers, so every family shows; at most 25. `family`
 * gives an effect's family (the registry's by default; tests pass their own).
 */
export function popularFrom<N extends string>(
  picks: readonly N[],
  names: readonly N[],
  family: (name: N) => string = (name) => effectRegistry[name as unknown as EffectName].family,
): N[] {
  const covered = new Set(picks.map(family));
  const firsts = new Set<N>();
  const seen = new Set<string>();
  for (const name of names) {
    const own = family(name);
    if (!covered.has(own) && !seen.has(own)) firsts.add(name);
    seen.add(own);
  }
  return names.filter((name) => picks.includes(name) || firsts.has(name)).slice(0, maxChoices);
}

/** `popularFrom` over the registry: what `/effect` lists when nothing is typed. */
export const popularEffects: readonly EffectName[] = popularFrom(popularPicks, effectNames);

/**
 * `/effect`'s `effect` suggestions for what was typed: the effect of exactly that name, then those
 * whose name or label starts with it, then those whose name, label or family contains it, each in
 * registry order. Nothing typed lists `popularEffects`.
 */
export function effectChoices(typed: string): ValueChoice[] {
  const names = typed.trim() ? rankEffects(effectNames, typed) : popularEffects;
  return names.slice(0, maxChoices).map(effectChoice);
}

/** The ranking behind `effectChoices`, over any list of effect names (exported for tests). */
export function rankEffects<N extends string>(
  names: readonly N[],
  typed: string,
  describe: (name: N) => { label: string; family: string } = (name) => {
    const { label, family } = effectRegistry[name as unknown as EffectName];
    return { label, family: effectFamilies[family] };
  },
): N[] {
  const text = typed.trim().toLowerCase();
  const exact: N[] = [];
  const starts: N[] = [];
  const contains: N[] = [];
  for (const name of names) {
    const { label, family } = describe(name);
    const keys = [name, label.toLowerCase()];
    if (text && name === text) exact.push(name);
    else if (keys.some((key) => key.startsWith(text))) starts.push(name);
    else if ([...keys, family.toLowerCase()].some((key) => key.includes(text))) contains.push(name);
  }
  return [...exact, ...starts, ...contains];
}

/**
 * `/effect`'s `value` suggestions: values of the chosen effect's parameter matching what was typed.
 * The `effect` option is whatever was typed there, read by `resolveEffectName`; an unknown effect,
 * or one without a parameter, gets none.
 */
export function effectValueChoices(effectText: string | null, typed: string): ValueChoice[] {
  const name = resolveEffectName(effectText ?? '');
  if (!name) return [];
  const { param } = effectRegistry[name];
  return param ? paramSuggestions(param, typed).slice(0, maxChoices) : [];
}

/**
 * The texts a pipe's last step may become, for what was typed of it: effect names (`popularEffects`
 * when nothing is typed, else ranked as `effectChoices` ranks them), or once an effect is named,
 * it alone and with each suggested value of its parameter (`swirl 5`, `tint blue`). The start of a
 * label of several words names its effect too (`hue s` offers `hue`, `hue 90`...). After a whole
 * step, a word that cannot be its value starts the next step (`deepfry > swirl` for `deepfry sw`).
 */
function stepCompletions(typed: string): string[] {
  const words = typed.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return [...popularEffects];
  const effect = namedAlone(words.join(' '));
  if (effect) return withValues(effect);
  if (words.length === 1) return rankEffects(effectNames, typed);
  const text = words.join(' ').toLowerCase();
  const labelled = effectNames
    .filter((name) => effectRegistry[name].label.toLowerCase().startsWith(text))
    .flatMap(withValues);
  const before = words.slice(0, -1).join(' ');
  const last = words.at(-1) ?? '';
  // An effect, then (the start of) its value.
  const named = namedAlone(before);
  const param = named && effectParam(named);
  if (named && param) {
    return [
      ...labelled,
      ...paramSuggestions(param, last).map((choice) => `${named} ${choice.value}`),
    ];
  }
  // A whole step, then the start of the next one with no separator typed: it is put in.
  const step = parsePipeStep(before, 0);
  if (!('error' in step)) {
    return [
      ...labelled,
      ...rankEffects(effectNames, last).map((name) => pipeText([step.text, name])),
    ];
  }
  return rankEffects(effectNames, typed);
}

/** An effect alone, then with each suggested value of its parameter (`swirl`, `swirl 5`...). */
function withValues(effect: EffectName): string[] {
  const param = effectParam(effect);
  const values = param ? paramSuggestions(param, '') : [];
  return [effect, ...values.map((choice) => `${effect} ${choice.value}`)];
}

/** The effect `text` names with no value after it, as a pipe's step reads it. */
function namedAlone(text: string): EffectName | undefined {
  const parsed = parsePipeStep(text, 0);
  return 'error' in parsed || parsed.step.value !== undefined ? undefined : parsed.step.effect;
}

/**
 * `/pipe`'s `effects` suggestions: what was typed with its last step completed
 * (`stepCompletions`) and the steps before it as `pipeText` writes them (`Deep fry > sw` offers
 * `deepfry > swirl`, then `deepfry > swirl 5`...; `deepfry sw` offers `deepfry > swirl`, putting
 * the separator in). A choice's name is its value, so the text Discord
 * leaves in the box when one is picked reads the same, and typing on (` > spin`) keeps it. None
 * when a step before the last does not parse or would go past `maxPipeSteps`, and no choice over
 * Discord's 100 characters.
 */
export function pipeChoices(typed: string): ValueChoice[] {
  const segments = pipeSegments(typed);
  const last = segments.pop() ?? '';
  const earlier: string[] = [];
  for (const segment of segments.filter((text) => text.length > 0)) {
    const parsed = parsePipeStep(segment, earlier.length);
    if ('error' in parsed) return [];
    earlier.push(parsed.text);
  }
  if (earlier.length >= maxPipeSteps) {
    const whole = pipeText(earlier);
    return last || whole.length > maxChoiceLength ? [] : [{ name: whole, value: whole }];
  }
  const head = earlier.length > 0 ? `${pipeText(earlier)} ${pipeSeparator} ` : '';
  return stepCompletions(last)
    .map((step) => `${head}${step}`)
    .filter((text) => text.length <= maxChoiceLength && pipeSegments(text).length <= maxPipeSteps)
    .slice(0, maxChoices)
    .map((text) => ({ name: text, value: text }));
}
