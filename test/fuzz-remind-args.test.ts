import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  chooseTarget,
  parseRemindPrefix,
  reminderLimits,
  remindMessages,
} from '../src/features/reminders/index.js';

const hour = 3_600_000;

describe('parseRemindPrefix examples', () => {
  it('reads a duration and text, in the channel by default', () => {
    expect(parseRemindPrefix('2h stretch', '?')).toEqual({
      kind: 'set',
      where: 'channel',
      delayMs: 2 * hour,
      text: 'stretch',
    });
  });

  it('reads dm and here', () => {
    expect(parseRemindPrefix('dm 1h30m read', '?')).toEqual({
      kind: 'set',
      where: 'dm',
      delayMs: 5_400_000,
      text: 'read',
    });
    expect(parseRemindPrefix('here 10m x', '?')).toEqual({
      kind: 'set',
      where: 'channel',
      delayMs: 600_000,
      text: 'x',
    });
    expect(parseRemindPrefix('DM 2d 4h stretch', '?')).toMatchObject({
      kind: 'set',
      where: 'dm',
      delayMs: 52 * hour,
    });
  });

  it('reads list and cancel', () => {
    expect(parseRemindPrefix('list', '?')).toEqual({ kind: 'list' });
    expect(parseRemindPrefix('cancel 12', '?')).toEqual({ kind: 'cancel', id: 12 });
  });

  it('refuses a bad id, missing text, an out of bounds duration and nothing at all', () => {
    for (const rest of [
      'cancel abc',
      'cancel',
      'cancel 0',
      'cancel 12 more',
      'cancel 99999999999999999999',
      '5m',
      'dm 5m',
      '0m x',
      '400d x',
      '',
      'dm',
      'stretch in 2h',
      `1h ${'a'.repeat(reminderLimits.maxTextLength + 1)}`,
    ]) {
      expect(parseRemindPrefix(rest, '?').kind, rest).toBe('error');
    }
    expect(parseRemindPrefix('5m', '?')).toEqual({
      kind: 'error',
      message: remindMessages.noText('?'),
    });
    expect(parseRemindPrefix('cancel abc', '?')).toEqual({
      kind: 'error',
      message: remindMessages.badId('?'),
    });
  });

  it('keeps a repeated unit in the text', () => {
    expect(parseRemindPrefix('1h 1h x', '?')).toEqual({
      kind: 'set',
      where: 'channel',
      delayMs: hour,
      text: '1h x',
    });
  });

  it('takes text of exactly the limit', () => {
    const text = 'a'.repeat(reminderLimits.maxTextLength);
    expect(parseRemindPrefix(`1h ${text}`, '?')).toMatchObject({ kind: 'set', text });
  });

  it('counts the text limit in code points, so an emoji is one character', () => {
    const emoji = '😀'.repeat(reminderLimits.maxTextLength);
    expect(emoji.length).toBe(2 * reminderLimits.maxTextLength);
    expect(parseRemindPrefix(`1h ${emoji}`, '?')).toMatchObject({ kind: 'set', text: emoji });
    expect(parseRemindPrefix(`1h ${emoji}😀`, '?')).toEqual({
      kind: 'error',
      message: remindMessages.textTooLong,
    });
  });
});

describe('parseRemindPrefix properties', () => {
  const word = fc.oneof(
    fc.constantFrom('dm', 'here', 'list', 'cancel', '1h', '30m', '2d4h', '0m', '400d', '1h1h'),
    fc.string({ maxLength: 12 }),
    fc.integer({ min: -5, max: 1e12 }).map(String),
  );
  const rest = fc.oneof(
    fc.string({ maxLength: 600 }),
    fc.array(word, { maxLength: 8 }).map((words) => words.join(' ')),
  );

  it('never throws, and a parsed set is within bounds', async () => {
    await fc.assert(
      fc.property(rest, (input) => {
        const parsed = parseRemindPrefix(input, '?');
        if (parsed.kind === 'set') {
          expect(parsed.delayMs).toBeGreaterThanOrEqual(reminderLimits.minDelayMs);
          expect(parsed.delayMs).toBeLessThanOrEqual(reminderLimits.maxDelayMs);
          expect(parsed.text.length).toBeGreaterThanOrEqual(1);
          expect(Array.from(parsed.text).length).toBeLessThanOrEqual(reminderLimits.maxTextLength);
          expect(parsed.text).toBe(parsed.text.trim());
        }
        if (parsed.kind === 'cancel') {
          expect(Number.isSafeInteger(parsed.id) && parsed.id > 0).toBe(true);
        }
        if (parsed.kind === 'error') expect(parsed.message.length).toBeGreaterThan(0);
      }),
    );
  });
});

describe('chooseTarget', () => {
  it('defaults to the channel in a server with the bot and to DM elsewhere', () => {
    expect(
      chooseTarget({ inBotGuild: true, guildId: '2', channelId: '3', requested: null }),
    ).toEqual({ target: 'channel', guildId: '2', channelId: '3' });
    expect(
      chooseTarget({ inBotGuild: false, guildId: '2', channelId: '3', requested: null }),
    ).toEqual({ target: 'dm', guildId: null, channelId: null });
    expect(
      chooseTarget({ inBotGuild: false, guildId: null, channelId: '3', requested: null }),
    ).toEqual({ target: 'dm', guildId: null, channelId: null });
  });

  it('honours dm everywhere and refuses channel without the bot', () => {
    expect(
      chooseTarget({ inBotGuild: true, guildId: '2', channelId: '3', requested: 'dm' }),
    ).toEqual({ target: 'dm', guildId: null, channelId: null });
    expect(
      chooseTarget({ inBotGuild: false, guildId: '2', channelId: '3', requested: 'channel' }),
    ).toEqual({ error: remindMessages.channelWithoutBot });
    expect(
      chooseTarget({ inBotGuild: false, guildId: null, channelId: '3', requested: 'channel' }),
    ).toEqual({ error: remindMessages.channelWithoutBot });
  });

  it('never gives a channel target without both IDs', async () => {
    const id = fc.option(fc.constantFrom('2', '3'), { nil: null });
    await fc.assert(
      fc.property(
        fc.boolean(),
        id,
        id,
        fc.constantFrom('dm', 'channel', null),
        (inBotGuild, guildId, channelId, requested) => {
          const chosen = chooseTarget({
            inBotGuild,
            guildId,
            channelId,
            requested: requested as 'dm' | 'channel' | null,
          });
          if ('error' in chosen) return;
          if (chosen.target === 'channel') {
            expect(chosen.guildId).not.toBeNull();
            expect(chosen.channelId).not.toBeNull();
          } else {
            expect(chosen).toEqual({ target: 'dm', guildId: null, channelId: null });
          }
        },
      ),
    );
  });
});
