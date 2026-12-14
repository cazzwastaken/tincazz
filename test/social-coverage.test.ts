import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  actionScenes,
  bundledFontsHave,
  cardName,
  drawableName,
  drawsGrapheme,
  shipVerdicts,
} from '../src/features/social/index.js';
import { graphemes } from '../src/features/social/names.js';

// A toy font: ASCII letters, space, the grinning face and the red heart.
const toy = (code: number) =>
  (code >= 0x41 && code <= 0x7a) || code === 0x20 || code === 0x1f600 || code === 0x2764;

describe('drawsGrapheme', () => {
  it('needs every code point, ignoring presentation selectors', () => {
    expect(drawsGrapheme('A', toy)).toBe(true);
    expect(drawsGrapheme('❤️', toy)).toBe(true);
    expect(drawsGrapheme('Ж', toy)).toBe(false);
  });

  it('refuses emoji sequences a monochrome font breaks apart', () => {
    expect(drawsGrapheme('👨‍👩‍👧', () => true)).toBe(false);
    expect(drawsGrapheme('🇯🇵', () => true)).toBe(false);
    expect(drawsGrapheme('👍🏽', () => true)).toBe(false);
    expect(drawsGrapheme('1️⃣', () => true)).toBe(false);
    expect(drawsGrapheme('🏴󠁧󠁢󠁳󠁣󠁴󠁿', () => true)).toBe(false);
  });
});

describe('drawableName', () => {
  it('keeps a drawable name, drops undrawable emoji, leaves off a name with undrawable letters', () => {
    expect(drawableName('Alice', toy)).toBe('Alice');
    expect(drawableName('Al 😀', toy)).toBe('Al 😀');
    expect(drawableName('🇯🇵 Kenji 👨‍👩‍👧', toy)).toBe('Kenji');
    expect(drawableName('Bob Жук', toy)).toBeNull();
    expect(drawableName('👨‍👩‍👧', toy)).toBeNull();
  });

  it('drops keycaps like other undrawable emoji, keeping plain digits and symbols', () => {
    const ascii = (code: number) => code >= 0x20 && code <= 0x7e;
    expect(drawableName('1️⃣ Bob', ascii)).toBe('Bob');
    expect(drawableName('#️⃣Bob*️⃣', ascii)).toBe('Bob');
    expect(drawableName('Player 1 #2 *', ascii)).toBe('Player 1 #2 *');
    expect(drawableName('1️⃣', ascii)).toBeNull();
  });

  it('draws a name with a ZWNJ, like one with a ZWJ between letters', () => {
    expect(drawsGrapheme('a\u200c', toy)).toBe(true);
    expect(drawableName('a\u200cb', toy)).toBe('a\u200cb');
    expect(drawableName('Mi\u200cna 😀', toy)).toBe('Mi\u200cna 😀');
  });

  it('returns null or a name whose every grapheme draws', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 20 }), (name) => {
        const drawn = drawableName(name, toy);
        if (drawn === null) return;
        expect(drawn.trim().length).toBeGreaterThan(0);
        for (const part of graphemes(drawn)) expect(drawsGrapheme(part, toy)).toBe(true);
      }),
    );
  });
});

describe('the bundled fonts', () => {
  it('draw Latin, Cyrillic, Greek and plain emoji, not CJK, Arabic, Hebrew or Thai', () => {
    for (const name of ['Alice', 'Zoë', 'Алиса', 'Ελένη', 'Café ☕', '😀']) {
      expect(cardName(name), name).toBe(name);
    }
    for (const name of ['张伟', 'محمد', 'שרה', 'สมชาย', 'Bob 张', '👨‍👩‍👧', '★彡']) {
      expect(cardName(name), name).toBeNull();
    }
    expect(cardName('🇯🇵 Kenji')).toBe('Kenji');
    expect(cardName('1️⃣ Kenji')).toBe('Kenji');
    expect(cardName('Nik\u200cki')).toBe('Nik\u200cki');
  });

  it('draw every verdict and every word an action pops', () => {
    const words = [
      ...Object.values(shipVerdicts).flat(),
      ...Object.values(actionScenes).flatMap((scene) => (scene.labels ?? []).map((l) => l.text)),
    ];
    for (const text of words) {
      for (const part of graphemes(text)) {
        expect(drawsGrapheme(part, bundledFontsHave), `${text}: ${part}`).toBe(true);
      }
    }
  });
});

describe('the ship card', () => {
  it('leaves off a couple name the fonts cannot draw', async () => {
    const { drawShipCard, ship } = await import('../src/features/social/index.js');
    const base = ship({ id: '1', name: 'A' }, { id: '2', name: 'B' });
    const draw = (name: string) => drawShipCard([null, null], { ...base, name }, 0.5);
    const [cjk, otherCjk, latin] = await Promise.all([draw('张伟'), draw('李娜'), draw('Alice')]);
    expect(cjk.data.equals(otherCjk.data)).toBe(true);
    expect(cjk.data.equals(latin.data)).toBe(false);
  });
});
