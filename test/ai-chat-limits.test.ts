import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { aiChat, createLimits } from '../src/features/ai-chat/index.js';

describe('ai chat limits', () => {
  it('holds a user to the cooldown and lets others through', () => {
    const limits = createLimits(10_000, 100);
    expect(limits.check('a', 0)).toBe('ok');
    expect(limits.check('a', 9_999)).toBe('cooldown');
    expect(limits.check('b', 9_999)).toBe('ok');
    expect(limits.check('a', 10_000)).toBe('ok');
  });

  it('lets a held-back user be told once per window', () => {
    const limits = createLimits(10_000, 100);
    expect(limits.held('a', 0)).toBe(true);
    expect(limits.held('a', 1)).toBe(false);
    expect(limits.held('b', 1)).toBe(true);
    expect(limits.held('a', aiChat.heldNoticeMs)).toBe(true);
  });

  it('tells a user AI chat is off once per window per server', () => {
    const limits = createLimits(10_000, 100);
    const window = aiChat.disabledNotice.perUserMs;
    expect(limits.disabled('g', 'c1', 'a', 0)).toBe(true);
    expect(limits.disabled('g', 'c2', 'a', window - 1)).toBe(false);
    expect(limits.disabled('g', 'c2', 'b', 1)).toBe(true);
    expect(limits.disabled('h', 'c3', 'a', 1)).toBe(true);
    expect(limits.disabled('g', 'c4', 'a', window)).toBe(true);
  });

  it('shows one notice at a time in a channel', () => {
    const limits = createLimits(10_000, 100);
    const { perChannelMs } = aiChat.disabledNotice;
    expect(limits.disabled('g', 'c', 'a', 0)).toBe(true);
    expect(limits.disabled('g', 'c', 'b', perChannelMs - 1)).toBe(false);
    // Held back by the channel, so b is not counted and is told once the channel frees up.
    expect(limits.disabled('g', 'c', 'b', perChannelMs)).toBe(true);
  });

  it('does not extend the cooldown for a refused request', () => {
    const limits = createLimits(10_000, 100);
    limits.check('a', 0);
    limits.check('a', 9_000);
    expect(limits.check('a', 10_000)).toBe('ok');
  });

  it('caps the global rate per minute and recovers as the window slides', () => {
    const limits = createLimits(0, 20);
    for (let i = 0; i < 20; i++) expect(limits.check(`u${i}`, i * 1_000)).toBe('ok');
    expect(limits.check('late', 30_000)).toBe('rate');
    expect(limits.check('later', 60_000)).toBe('ok');
  });

  it('does not count a request refused for the cooldown against the global rate', () => {
    const limits = createLimits(10_000, 2);
    expect(limits.check('a', 0)).toBe('ok');
    for (let i = 0; i < 10; i++) expect(limits.check('a', 100 + i)).toBe('cooldown');
    expect(limits.check('b', 200)).toBe('ok');
  });

  it('never allows more than the rate in any minute (property)', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 5_000 })), {
          maxLength: 200,
        }),
        (steps) => {
          const limits = createLimits(1_000, 5);
          let now = 0;
          const allowed: number[] = [];
          for (const [user, gap] of steps) {
            now += gap;
            if (limits.check(`u${user}`, now) === 'ok') allowed.push(now);
          }
          for (const at of allowed) {
            expect(allowed.filter((t) => t > at - 60_000 && t <= at).length).toBeLessThanOrEqual(5);
          }
        },
      ),
    );
  });
});
