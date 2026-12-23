import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import {
  highlightMessageEdit,
  safeMessageExcerpt,
} from '../src/features/moderation/message-diff.js';

it('strikes removed words and underlines added words inline', () => {
  expect(highlightMessageEdit('tet', 'test')).toEqual({
    before: '~~tet~~',
    after: '__test__',
  });
  expect(
    highlightMessageEdit('please keep this old phrase', 'please keep this new phrase'),
  ).toEqual({
    before: 'please keep this ~~old~~ phrase',
    after: 'please keep this __new__ phrase',
  });
  expect(highlightMessageEdit('one two three', 'one three')).toEqual({
    before: 'one ~~two~~ three',
    after: 'one three',
  });
});

it('highlights deletion to no text without losing the before excerpt', () => {
  expect(highlightMessageEdit('old text', '')).toEqual({
    before: '~~old~~ ~~text~~',
    after: '(no text)',
  });
});

it('does not confuse literal placeholder text with an empty message', () => {
  expect(highlightMessageEdit('(no text)', 'new text')).toEqual({
    before: '~~(no~~ ~~text)~~',
    after: '__new__ __text__',
  });
  expect(highlightMessageEdit('old text', '(no text)')).toEqual({
    before: '~~old~~ ~~text~~',
    after: '__(no__ __text)__',
  });
  expect(highlightMessageEdit('old text', '\u0000')).toEqual({
    before: '~~old~~ ~~text~~',
    after: '(no text)',
  });
  expect(highlightMessageEdit('\u202E(no text)', 'new text')).toEqual({
    before: '~~(no~~ ~~text)~~',
    after: '__new__ __text__',
  });
});

it('bounds excerpts before diffing and keeps untrusted formatting inert', () => {
  const result = highlightMessageEdit(
    'old @everyone <@123> `fake` [link](https://evil.test) https://private.test',
    'new @everyone <@123> `fake` [link](https://evil.test) https://private.test',
  );
  expect(result.before).toContain('~~old~~');
  expect(result.after).toContain('__new__');
  expect(result.before).toContain('＠everyone');
  expect(result.before).toContain('\\<＠123›');
  expect(result.before).toContain('ˋfakeˋ');
  expect(result.before).toContain('[link]');
  expect(result.before).toContain('https://evil.test');
  expect(result.before).toContain('https://private.test');
  expect(result.before).not.toMatch(/@everyone|<@123|`fake`/);
  expect(safeMessageExcerpt(`start ${'x'.repeat(300)}`)).toHaveLength(241);
});

it('shows both URLs when a link is the only change', () => {
  const before = 'https://example.test/users/@name?x=1&y=2';
  const after = before.replace('y=2', 'y=3');
  expect(highlightMessageEdit(before, after)).toEqual({
    before: `~~${before}~~`,
    after: `__${after}__`,
  });
});

it('returns bounded inert strings for arbitrary message text', async () => {
  await fc.assert(
    fc.property(fc.string({ unit: 'binary' }), fc.string({ unit: 'binary' }), (before, after) => {
      const diff = highlightMessageEdit(before, after);
      expect(diff.before.length).toBeLessThanOrEqual(1600);
      expect(diff.after.length).toBeLessThanOrEqual(1600);
      expect(diff.before).not.toMatch(/<@|@everyone|@here/);
      expect(diff.after).not.toMatch(/<@|@everyone|@here/);
    }),
  );
});
