import fc from 'fast-check';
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
  rankEffects,
} from '../src/features/imaging/index.js';

const values = (choices: { value: string }[]) => choices.map((choice) => choice.value);

describe('effect autocomplete', () => {
  it('lists the first 25 effects in registry order for nothing typed', () => {
    expect(values(effectChoices(''))).toEqual(effectNames.slice(0, 25));
    expect(values(effectChoices('   '))).toEqual(effectNames.slice(0, 25));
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

  it('never answers more than 25, only real effects, within name limits, without duplicates', () => {
    fc.assert(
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

  it('only suggests values /effect accepts', () => {
    fc.assert(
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
