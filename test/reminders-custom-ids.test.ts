import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeReminderButton,
  decodeReminderModalId,
  encodeReminderButton,
  encodeReminderModalId,
  messageLink,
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
  it('round trips every variant', async () => {
    await fc.assert(
      fc.property(button, (value) => {
        expect(decodeReminderButton(encodeReminderButton(value))).toEqual(value);
      }),
    );
  });

  it('uses the documented shapes', () => {
    expect(encodeReminderButton({ kind: 'snooze', id: 4, preset: 1 })).toBe('rem:snooze:4:1');
    expect(encodeReminderButton({ kind: 'stop', id: 4 })).toBe('rem:stop:4');
  });

  it('never throws on arbitrary strings', async () => {
    await fc.assert(fc.property(fc.string(), (text) => void decodeReminderButton(text)));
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

const snowflake = fc.stringMatching(/^[1-9]\d{16,19}$/);

describe('the Remind me modal custom ID', () => {
  it('round trips any channel and message snowflakes', async () => {
    await fc.assert(
      fc.property(snowflake, snowflake, (channelId, messageId) => {
        expect(decodeReminderModalId(encodeReminderModalId(channelId, messageId))).toEqual({
          channelId,
          messageId,
        });
      }),
    );
  });

  it('uses the documented shape', () => {
    expect(encodeReminderModalId('123456789012345678', '223456789012345678')).toBe(
      'rem:modal:123456789012345678:223456789012345678',
    );
  });

  it('never throws on arbitrary strings', async () => {
    await fc.assert(fc.property(fc.string(), (text) => void decodeReminderModalId(text)));
  });

  it.each([
    'rem:modal:123456789012345678',
    'rem:modal:123456789012345678:223456789012345678:1',
    'rem:modal:3:223456789012345678',
    'rem:modal:123456789012345678:x23456789012345678',
    'rem:stop:4',
    'rem:snooze:4:1',
    'cap:123456789012345678',
    '',
  ])('rejects %j', (text) => {
    expect(decodeReminderModalId(text)).toBeNull();
  });

  it('is never taken for a button', async () => {
    await fc.assert(
      fc.property(snowflake, snowflake, (channelId, messageId) => {
        expect(decodeReminderButton(encodeReminderModalId(channelId, messageId))).toBeNull();
      }),
    );
  });
});

describe('messageLink', () => {
  it('links a server message and a DM message with @me', () => {
    expect(messageLink('1', '2', '3')).toBe('https://discord.com/channels/1/2/3');
    expect(messageLink(null, '2', '3')).toBe('https://discord.com/channels/@me/2/3');
  });
});
