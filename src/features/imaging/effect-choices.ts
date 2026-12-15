import { choiceSeparator, paramSuggestions, type ValueChoice } from './effect-params.js';
import {
  type EffectName,
  effectFamilies,
  effectNames,
  effectRegistry,
  resolveEffectName,
} from './effect-registry.js';

/** The most choices Discord takes in one autocomplete answer. */
const maxChoices = 25;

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
