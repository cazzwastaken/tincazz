import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  channelNameMax,
  honeypotNameSuggestions,
  honeypotNames,
  parseChannelName,
  pickHoneypotName,
  rotationDue,
  rotationEveryMs,
} from '../src/features/honeypot/index.js';

const hour = 3_600_000;

describe('honeypot name list', () => {
  it('holds distinct, valid channel names that never say honeypot', () => {
    expect(new Set(honeypotNames).size).toBe(honeypotNames.length);
    expect(honeypotNames.length).toBeGreaterThanOrEqual(20);
    for (const name of honeypotNames) {
      expect(parseChannelName(name)).toEqual({ ok: true, name });
      expect(name).toMatch(/^[a-z0-9-]+$/);
      expect(name).not.toMatch(/honey|pot|trap|bait/);
    }
  });

  it('tells people not to post in every name', () => {
    const cue =
      /not|dont|no-|closed|quiet|silent|empty|blank|off-limits|keep-out|elsewhere|wrong|shh|silence|disabled|look-dont|read-dont/;
    for (const name of honeypotNames) expect(name).toMatch(cue);
  });
});

describe('parseChannelName', () => {
  it('normalizes what staff type the way Discord shows it', () => {
    expect(parseChannelName('  Do Not   Post ')).toEqual({ ok: true, name: 'do-not-post' });
    expect(parseChannelName('ne-pas-écrire')).toEqual({ ok: true, name: 'ne-pas-écrire' });
    expect(parseChannelName('🍯-stay-out')).toEqual({ ok: true, name: '🍯-stay-out' });
    expect(parseChannelName('under_score')).toEqual({ ok: true, name: 'under_score' });
    // A joined emoji keeps its zero width joiner and variation selector.
    const coder = '\u{1F469}\u200d\u{1F4BB}-no-chat-\u2764\ufe0f';
    expect(parseChannelName(coder)).toEqual({ ok: true, name: coder });
    expect(parseChannelName('a\u200bb').ok).toBe(false);
  });

  it('refuses empty, too long and punctuated names', () => {
    expect(parseChannelName('   ').ok).toBe(false);
    expect(parseChannelName('a'.repeat(channelNameMax)).ok).toBe(true);
    expect(parseChannelName('a'.repeat(channelNameMax + 1)).ok).toBe(false);
    for (const bad of ['no@everyone', '<#123>', 'a.b', 'what?', '**bold**', 'x/y']) {
      expect(parseChannelName(bad).ok, bad).toBe(false);
    }
  });

  it('only ever returns a lower case name without spaces, within the limit, stable on reparse', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 140 }), (input) => {
        const result = parseChannelName(input);
        if (!result.ok) {
          expect(result.error.length).toBeGreaterThan(0);
          return;
        }
        const { name } = result;
        expect(name.length).toBeGreaterThan(0);
        expect(name.length).toBeLessThanOrEqual(channelNameMax);
        expect(name).not.toMatch(/\s/);
        expect(name).toBe(name.toLowerCase());
        expect(name).not.toMatch(/[@#<>:*`|~\\/.,!?'"()[\]{}]/);
        expect(parseChannelName(name)).toEqual({ ok: true, name });
      }),
    );
  });
});

describe('honeypotNameSuggestions', () => {
  it('offers names containing what was typed, spaces as dashes, at most 25', async () => {
    expect(honeypotNameSuggestions('')).toHaveLength(Math.min(25, honeypotNames.length));
    expect(honeypotNameSuggestions('Do Not')).toContain('do-not-post');
    expect(honeypotNameSuggestions('zzz')).toEqual([]);
    await fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (typed) => {
        const out = honeypotNameSuggestions(typed);
        expect(out.length).toBeLessThanOrEqual(25);
        for (const name of out) expect(honeypotNames).toContain(name);
      }),
    );
  });
});

describe('pickHoneypotName', () => {
  it('picks a listed name other than the current one, for any random value', async () => {
    const current = fc.constantFrom<string | undefined>(undefined, 'general', ...honeypotNames);
    const random = fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true });
    await fc.assert(
      fc.property(current, random, (now, r) => {
        const name = pickHoneypotName(now, () => r);
        expect(honeypotNames).toContain(name);
        expect(name).not.toBe(now);
      }),
    );
  });

  it('can reach every name', () => {
    const seen = new Set(
      honeypotNames.map((_, i) => pickHoneypotName(undefined, () => i / honeypotNames.length)),
    );
    expect(seen.size).toBe(honeypotNames.length);
  });
});

describe('rotationDue', () => {
  it('is never due when off, and due at once without an earlier rename', () => {
    expect(rotationDue('off', undefined, 10, 0)).toBe(false);
    expect(rotationDue('daily', undefined, 10, 0)).toBe(true);
    expect(rotationDue('weekly', 20, 10, 0)).toBe(true);
  });

  it('waits a day or a week, give or take the job slack', () => {
    const at = 1_000 * hour;
    expect(rotationDue('daily', at, at + rotationEveryMs.daily - hour, hour / 2)).toBe(false);
    // An hourly tick a few seconds early still renames at the same hour.
    expect(rotationDue('daily', at, at + rotationEveryMs.daily - 5_000, hour / 2)).toBe(true);
    expect(rotationDue('weekly', at, at + rotationEveryMs.daily, hour / 2)).toBe(false);
    expect(rotationDue('weekly', at, at + rotationEveryMs.weekly, hour / 2)).toBe(true);
  });
});
