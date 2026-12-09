import { container } from '@sapphire/framework';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModEvent } from '../src/features/logs/events.js';
import { logMod } from '../src/features/logs/send.js';
import { logNoisyModEvent, noisyLogLimits } from '../src/features/moderation/message-budget.js';

vi.mock('../src/features/logs/send.js', () => ({ logMod: vi.fn(async () => true) }));

const notice = (): ModEvent => ({ type: 'messages_bulk_deleted', channelId: '1', count: 2 });

/** Makes every send hang until `release` is called. */
function hangSends() {
  const waiting: Array<() => void> = [];
  vi.mocked(logMod).mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        waiting.push(() => resolve(true));
      }),
  );
  return () => {
    for (const resolve of waiting.splice(0)) resolve();
  };
}

const sentTo = () => vi.mocked(logMod).mock.calls.map(([guildId]) => guildId);

beforeEach(() => {
  container.moderationLogBudgets = undefined;
  vi.mocked(logMod).mockReset();
  vi.mocked(logMod).mockResolvedValue(true);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_200_000);
});
afterEach(() => vi.useRealTimers());

describe('noisy mod log budget', () => {
  it("does not let one server's stuck sends drop another server's cards", async () => {
    const release = hangSends();
    const pending: Promise<boolean>[] = [];
    for (let i = 0; i < 20; i++) pending.push(logNoisyModEvent('a', notice, { bucket: 'audit' }));
    const accepted = sentTo().length;
    expect(accepted).toBe(noisyLogLimits.maxInFlightPerGuild);
    const other = logNoisyModEvent('b', notice, { bucket: 'audit' });
    expect(sentTo().at(-1)).toBe('b');
    release();
    expect(await other).toBe(true);
    const results = await Promise.all(pending);
    expect(results.filter(Boolean)).toHaveLength(accepted);
  });

  it('frees a server’s in-flight slots once its sends finish', async () => {
    const release = hangSends();
    const first: Promise<boolean>[] = [];
    for (let i = 0; i < noisyLogLimits.maxInFlightPerGuild; i++) {
      first.push(logNoisyModEvent('a', notice, { bucket: 'audit' }));
    }
    expect(await Promise.race([logNoisyModEvent('a', notice, { bucket: 'audit' })])).toBe(false);
    release();
    await Promise.all(first);
    vi.mocked(logMod).mockResolvedValue(true);
    expect(await logNoisyModEvent('a', notice, { bucket: 'audit' })).toBe(true);
  });

  it('does not hold a send slot while a card waits on its slow preparation', async () => {
    let finish: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const waiting: Promise<boolean>[] = [];
    for (let i = 0; i < noisyLogLimits.maxInFlightPerGuild; i++) {
      waiting.push(logNoisyModEvent('a', notice, { prepare: () => slow }));
    }
    // Every slot would be taken if the wait counted as a send in flight.
    expect(await logNoisyModEvent('a', notice)).toBe(true);
    finish();
    expect(await Promise.all(waiting)).toEqual(waiting.map(() => true));
  });

  it('hands what preparation found to the card', async () => {
    const build = vi.fn((deleter: string | undefined): ModEvent => {
      expect(deleter).toBe('31');
      return notice();
    });
    expect(await logNoisyModEvent('a', build, { prepare: async () => '31' })).toBe(true);
    expect(build).toHaveBeenCalledOnce();
  });

  it('keeps message, audit and AutoMod allowances independent', async () => {
    for (let i = 0; i < 20; i++) await logNoisyModEvent('a', notice);
    expect(sentTo()).toHaveLength(10);
    expect(await logNoisyModEvent('a', notice)).toBe(false);
    expect(await logNoisyModEvent('a', notice, { bucket: 'automod' })).toBe(true);
    expect(await logNoisyModEvent('a', notice, { bucket: 'audit' })).toBe(true);

    for (let i = 0; i < 40; i++) await logNoisyModEvent('b', notice, { bucket: 'automod' });
    expect(await logNoisyModEvent('b', notice, { bucket: 'automod' })).toBe(false);
    expect(await logNoisyModEvent('b', notice)).toBe(true);
    expect(await logNoisyModEvent('b', notice, { bucket: 'audit' })).toBe(true);
  });

  it('starts a fresh allowance in the next window', async () => {
    for (let i = 0; i < 11; i++) await logNoisyModEvent('a', notice);
    expect(await logNoisyModEvent('a', notice)).toBe(false);
    vi.setSystemTime(1_230_000);
    expect(await logNoisyModEvent('a', notice)).toBe(true);
  });
});
