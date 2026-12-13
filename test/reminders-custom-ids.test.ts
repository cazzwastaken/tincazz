import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeReminderButton,
  encodeReminderButton,
  type ReminderButton,
} from '../src/features/reminders/index.js';

const id = fc.integer({ min: 1, max: 2 ** 31 });
const button = fc.oneof<fc.Arbitrary<ReminderButton>[]>(
  fc.record({
    kind: fc.constant('snooze' as const),
    id,
    preset: fc.constantFrom(0 as const, 1 as const, 2 as const),
  }),
  fc.record({ kind: fc.constant('stop' as const), id }),
);

describe('reminder button custom IDs', () => {
  it('round trips every variant', () => {
    fc.assert(
      fc.property(button, (value) => {
        expect(decodeReminderButton(encodeReminderButton(value))).toEqual(value);
      }),
    );
  });

  it('uses the documented shapes', () => {
    expect(encodeReminderButton({ kind: 'snooze', id: 4, preset: 1 })).toBe('rem:snooze:4:1');
    expect(encodeReminderButton({ kind: 'stop', id: 4 })).toBe('rem:stop:4');
  });

  it('never throws on arbitrary strings', () => {
    fc.assert(fc.property(fc.string(), (text) => void decodeReminderButton(text)));
  });

  it.each([
    'rem:snooze:1:3',
    'rem:snooze:0:0',
    'rem:stop:x',
    'rem:stop:1:2',
    'rem:snooze:1',
    'rem:stop:01',
    'gamba:again:1:5',
    '',
  ])('rejects %j', (text) => {
    expect(decodeReminderButton(text)).toBeNull();
  });
});
