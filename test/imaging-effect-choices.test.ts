import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  colourNames,
  effectChoice,
  effectChoices,
  effectNames,
  effectParam,
  effectRegistry,
  effectValueChoices,
  isEffectName,
  parseEffectOptions,
  popularEffects,
  popularFrom,
  rankEffects,
  resolveEffectName,
  valueTextOf,
} from '../src/features/imaging/index.js';

const values = (choices: { value: string }[]) => choices.map((choice) => choice.value);

describe('effect autocomplete', () => {
  it('lists the hand-picked popular effects for nothing typed', () => {
    expect(values(effectChoices(''))).toEqual([...popularEffects]);
    expect(values(effectChoices('   '))).toEqual([...popularEffects]);
  });

  it('picks popular effects from every family, in registry order, within 25', () => {
    expect(popularEffects.length).toBeLessThanOrEqual(25);
    expect(new Set(popularEffects).size).toBe(popularEffects.length);
    const families = new Set(effectNames.map((name) => effectRegistry[name].family));
    expect(new Set(popularEffects.map((name) => effectRegistry[name].family))).toEqual(families);
    const order = popularEffects.map((name) => effectNames.indexOf(name));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(popularEffects).toEqual(
      expect.arrayContaining(['deepfry', 'tint', 'magik', 'bulge', 'spin', 'reverse']),
    );
  });

  it('adds the first effect of a family no favourite covers, and keeps 25 at most', () => {
    const family: Record<string, string> = {
      fry: 'filter',
      blur: 'filter',
      swirl: 'warp',
      bulge: 'warp',
      spin: 'motion',
      zoom: 'motion',
    };
    const names = Object.keys(family);
    // No favourite is a warp: the first warp joins, in list order, and only it.
    expect(popularFrom(['zoom', 'fry'], names, (name) => family[name] ?? '')).toEqual([
      'fry',
      'swirl',
      'zoom',
    ]);
    // Every family covered: just the favourites.
    expect(popularFrom(['blur', 'bulge', 'spin'], names, (name) => family[name] ?? '')).toEqual([
      'blur',
      'bulge',
      'spin',
    ]);
    const many = Array.from({ length: 40 }, (_, i) => `e${i}`);
    expect(popularFrom(many, many, () => 'one')).toEqual(many.slice(0, 25));
  });

  it('shows the label and family, with the name as the value', () => {
    expect(effectChoice('deepfry')).toEqual({ name: 'Deep fry · Filter', value: 'deepfry' });
    expect(effectChoice('reverse')).toEqual({ name: 'Reverse · GIF timing', value: 'reverse' });
  });

  it('puts name and label prefix matches before substring matches', () => {
    // `s`: spin, shake, speed, slow start with it; others only contain it.
    const s = values(effectChoices('S'));
    const starting = effectNames.filter(
      (n) => n.startsWith('s') || effectRegistry[n].label.toLowerCase().startsWith('s'),
    );
    expect(s.slice(0, starting.length)).toEqual(starting);
    expect(s).toContain('greyscale');
    // A label prefix counts: "Deep fry" for `deep`, "Speed up" for `speed`.
    expect(values(effectChoices('deep'))[0]).toBe('deepfry');
    expect(values(effectChoices('  Slow d'))).toEqual(['slow']);
  });

  it('matches a family name as a substring', () => {
    const inFamily = (family: string) =>
      effectNames.filter((n) => effectRegistry[n].family === family);
    expect(values(effectChoices('mirror'))).toEqual(
      expect.arrayContaining(['haah', 'waaw', 'hooh', 'woow']),
    );
    expect(values(effectChoices('gif timing'))).toEqual(inFamily('timing'));
    expect(effectChoices('zzzz')).toEqual([]);
  });

  it('never answers more than 25, only real effects, within name limits, without duplicates', async () => {
    await fc.assert(
      fc.property(fc.string(), (typed) => {
        const choices = effectChoices(typed);
        expect(choices.length).toBeLessThanOrEqual(25);
        expect(new Set(values(choices)).size).toBe(choices.length);
        for (const choice of choices) {
          expect(isEffectName(choice.value)).toBe(true);
          expect(choice.name.length).toBeGreaterThan(0);
          expect(choice.name.length).toBeLessThanOrEqual(100);
        }
      }),
    );
  });

  it('puts an exact name first, before longer names starting with it', () => {
    const info = { zoomblur: 'Zoom blur', zoom: 'Zoom', rezoom: 'Rezoom' } as const;
    const names = Object.keys(info) as (keyof typeof info)[];
    const describe = (name: keyof typeof info) => ({ label: info[name], family: 'Warp' });
    expect(rankEffects(names, 'ZOOM ', describe)).toEqual(['zoom', 'zoomblur', 'rezoom']);
    expect(rankEffects(names, 'zo', describe)).toEqual(['zoomblur', 'zoom', 'rezoom']);
    expect(rankEffects(names, 'warp', describe)).toEqual(names);
  });

  it('finds every effect by its name', () => {
    for (const name of effectNames) expect(values(effectChoices(name))[0], name).toBe(name);
  });
});

describe('value autocomplete', () => {
  it('suggests colours for tint, whatever case the effect was typed in', () => {
    expect(values(effectValueChoices('tint', ''))).toEqual(colourNames);
    expect(values(effectValueChoices(' TINT ', 'bl'))).toEqual(['blue', 'blurple']);
  });

  it('suggests nothing for an effect without a value, or an unknown or missing one', () => {
    expect(effectValueChoices('deepfry', '')).toEqual([]);
    expect(effectValueChoices('sparkle', 'red')).toEqual([]);
    expect(effectValueChoices(null, 'red')).toEqual([]);
  });

  it('only suggests values /effect accepts', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...effectNames), fc.string(), (effect, typed) => {
        const choices = effectValueChoices(effect, typed);
        if (!effectParam(effect)) expect(choices).toEqual([]);
        expect(choices.length).toBeLessThanOrEqual(25);
        for (const choice of choices) {
          expect(parseEffectOptions(effect, choice.value)).toHaveProperty('value');
        }
      }),
    );
  });
});

describe('typed text in /effect', () => {
  it('resolves an effect by name, label or choice name as shown, in any case', () => {
    for (const text of ['deepfry', ' DEEPFRY ', 'Deep fry', 'deep FRY', 'Deep fry · Filter']) {
      expect(resolveEffectName(text), text).toBe('deepfry');
    }
    expect(resolveEffectName('Haah (mirror left) · Mirror')).toBe('haah');
    expect(resolveEffectName('speed up')).toBe('speed');
    for (const text of ['', 'nope', 'sparkle · Filter', 'Deep', ' · Filter', 'constructor']) {
      expect(resolveEffectName(text), text).toBeUndefined();
    }
  });

  it('reads a value suggestion typed as shown', () => {
    expect(valueTextOf('red · #e53935 (default)')).toBe('red');
    expect(valueTextOf('4 (default)')).toBe('4');
    expect(valueTextOf(' #ff8800 ')).toBe('#ff8800');
    expect(parseEffectOptions('Tint · Colour', 'red · #e53935 (default)')).toEqual(
      parseEffectOptions('tint', 'red'),
    );
    expect(parseEffectOptions('Deep fry', null)).toEqual({ effect: 'deepfry' });
    expect(values(effectValueChoices('Tint · Colour', 'bl'))).toEqual(['blue', 'blurple']);
    expect(values(effectValueChoices('tint', ''))).toEqual(colourNames);
  });

  it('every effect choice resolves, whether its name or its value is submitted', async () => {
    await fc.assert(
      fc.property(fc.string(), (typed) => {
        for (const choice of effectChoices(typed)) {
          expect(resolveEffectName(choice.name)).toBe(choice.value);
          expect(resolveEffectName(choice.value)).toBe(choice.value);
          expect(parseEffectOptions(choice.name, null)).toEqual({ effect: choice.value });
        }
      }),
    );
  });

  it('every value choice resolves to the same value, as name or value, under any effect text', async () => {
    const valued = effectNames.filter((name) => effectParam(name));
    await fc.assert(
      fc.property(fc.constantFrom(...valued), fc.string(), (effect, typed) => {
        const effectTexts = [effect, effectChoice(effect).name, effectRegistry[effect].label];
        for (const effectText of effectTexts) {
          for (const choice of effectValueChoices(effectText, typed)) {
            const expected = parseEffectOptions(effect, choice.value);
            expect(expected).toHaveProperty('value');
            expect(parseEffectOptions(effectText, choice.name)).toEqual(expected);
            expect(parseEffectOptions(effectText, choice.value)).toEqual(expected);
          }
        }
      }),
    );
  });
});
