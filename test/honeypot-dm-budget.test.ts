import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import { honeypotConfig, resetDmBudget, takeDm } from '../src/features/honeypot/index.js';

const windows = [
  { max: 2, windowMs: 1_000 },
  { max: 3, windowMs: 10_000 },
];

beforeEach(() => resetDmBudget());

describe('honeypot DM budget', () => {
  it('refuses once a window is full and frees it as time passes', () => {
    expect(takeDm(0, windows)).toBe(true);
    expect(takeDm(10, windows)).toBe(true);
    expect(takeDm(20, windows)).toBe(false);
    // The short window has moved on, the long one still has room for one.
    expect(takeDm(1_010, windows)).toBe(true);
    expect(takeDm(2_100, windows)).toBe(false);
    expect(takeDm(10_000, windows)).toBe(true);
  });

  it('starts with the configured windows from tighter to looser', () => {
    const [short, long] = honeypotConfig.dmBudget;
    expect(short.max / short.windowMs).toBeGreaterThan(long.max / long.windowMs);
  });

  it('never lets more DMs through than any window allows', async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 5_000 }), { maxLength: 200 }), (gaps) => {
        resetDmBudget();
        const sent: number[] = [];
        let now = 0;
        for (const gap of gaps) {
          now += gap;
          if (takeDm(now, windows)) sent.push(now);
        }
        for (const { max, windowMs } of windows) {
          for (const at of sent) {
            expect(sent.filter((t) => t > at - windowMs && t <= at).length).toBeLessThanOrEqual(
              max,
            );
          }
        }
      }),
    );
  });
});
