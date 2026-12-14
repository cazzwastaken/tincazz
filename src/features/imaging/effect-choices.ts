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
 * `/effect`'s `effect` suggestions for what was typed: the effect of exactly that name, then those
 * whose name or label starts with it, then those whose name, label or family contains it, each in
 * registry order. Nothing typed lists the first 25 in registry order.
 */
export function effectChoices(typed: string): ValueChoice[] {
  return rankEffects(effectNames, typed).slice(0, maxChoices).map(effectChoice);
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
