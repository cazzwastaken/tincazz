import { readFileSync } from 'node:fs';
import type { User } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ImagingError } from '../src/features/imaging/errors.js';
import {
  bundledCodePoints,
  bundledFontFiles,
  cleanSubjectName,
  cmapCodePoints,
  drawableText,
  sanitizeTemplateText,
  subjectOf,
  undrawableText,
} from '../src/features/imaging/templates/index.js';
import { noMentionNames } from '../src/features/imaging/text.js';

const code = (char: string) => char.codePointAt(0) ?? 0;

/** Characters that need no glyph of their own. */
const ignorable = (c: number) =>
  c === 0x200c || c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0020 && c <= 0xe007f);

describe('bundled font coverage', () => {
  it('reads every bundled face', () => {
    for (const file of bundledFontFiles) {
      expect(cmapCodePoints(readFileSync(file)).size, file).toBeGreaterThan(50);
    }
  });

  it('covers Latin, Cyrillic, Greek, emoji, CJK and the other bundled scripts', () => {
    const points = bundledCodePoints();
    for (const char of ['A', 'é', 'ệ', 'Ж', 'Ω', '$', '€', '😀', '👍', '❤']) {
      expect(points.has(code(char)), char).toBe(true);
    }
    for (const char of [
      '田',
      '张',
      'あ',
      'カ',
      '한',
      'م',
      'ש',
      'ส',
      'ລ',
      'អ',
      'အ',
      'अ',
      'ক',
      'த',
      'ქ',
      'Հ',
      'አ',
    ]) {
      expect(points.has(code(char)), char).toBe(true);
    }
    // Egyptian hieroglyphs: no bundled face
    expect(points.has(0x13000)).toBe(false);
  });
});

describe('drawableText', () => {
  it('keeps what the fonts draw and leaves out the rest', () => {
    expect(drawableText('Cazz the Kid')).toBe('Cazz the Kid');
    expect(drawableText('Привет Ωμέγα')).toBe('Привет Ωμέγα');
    expect(drawableText('Tiếng Việt')).toBe('Tiếng Việt');
    expect(drawableText('田中 สวัสดี 김 مرحبا')).toBe('田中 สวัสดี 김 مرحبا');
    expect(drawableText('𓀀𓀁 Bob')).toBe('Bob');
    expect(drawableText('Bob 𓀀𓀁 Lee')).toBe('Bob Lee');
    expect(drawableText('𓀀')).toBe('');
    expect(drawableText('line one\n𓀀\nline two')).toBe('line one\nline two');
  });

  it('cuts colour emoji sequences to what the monochrome emoji font shows', () => {
    expect(drawableText('👍🏽 ok')).toBe('👍 ok');
    expect(drawableText('👨‍👩‍👧 fam')).toBe('👨 fam');
    expect(drawableText('🇫🇷 France')).toBe('🏳 France');
    expect(drawableText('🏴󠁧󠁢󠁥󠁮󠁧󠁿 eng')).toBe('🏴 eng');
    // a ZWJ inside a letter (Sinhala, Devanagari) is part of the script, not an emoji sequence
    expect(drawableText('ශ්\u200dරී')).toBe('ශ්\u200dරී');
    expect(drawableText('क्\u200dष')).toBe('क्\u200dष');
    expect(drawableText('1️⃣')).toBe('1️');
    expect(drawableText('❤️')).toBe('❤️');
  });

  it('only ever keeps code points some bundled face has, and is stable', async () => {
    const points = bundledCodePoints();
    await fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 40 }), (raw) => {
        const text = drawableText(raw);
        for (const char of text) {
          const c = code(char);
          expect(
            char === '\n' || char === ' ' || ignorable(c) || points.has(c),
            `U+${c.toString(16)}`,
          ).toBe(true);
        }
        expect(drawableText(text)).toBe(text);
      }),
    );
  });
});

describe('template text the fonts cannot draw', () => {
  it('drops uncovered characters, and refuses text with none left', () => {
    expect(sanitizeTemplateText('$5 and 𓀀𓀁', 'reward', noMentionNames)).toBe('$5 and');
    expect(() => sanitizeTemplateText('𓀀𓀁𓀂', 'epitaph', noMentionNames)).toThrow(undrawableText);
    expect(() => sanitizeTemplateText('𓀀', 'caption', noMentionNames)).toThrow(ImagingError);
    expect(sanitizeTemplateText('田中さん', 'epitaph', noMentionNames)).toBe('田中さん');
  });

  it('names fall back to one the fonts can draw', () => {
    const user = { id: '1', username: 'tanaka', globalName: '𓀀𓀁' } as unknown as User;
    expect(subjectOf(user, null).name).toBe('tanaka');
    expect(subjectOf(user, { displayName: 'Ж-man 🇫🇷' } as never).name).toBe('Ж-man 🏳');
    expect(subjectOf({ ...user, globalName: 'Tanaka 🐱' } as unknown as User, null).name).toBe(
      'Tanaka 🐱',
    );
    expect(cleanSubjectName('𓀀𓀁')).toBe('');
    expect(cleanSubjectName('田中')).toBe('田中');
  });
});
