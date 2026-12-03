import { container } from '@sapphire/framework';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { wagerCard } from '../src/features/gamba/cards.js';
import { loadGambaEmojis } from '../src/features/gamba/emojis.js';
import { gambaOutcomes, outcomeEmoji, outcomeKeys } from '../src/features/gamba/outcomes.js';
import { helpPage } from '../src/features/help/index.js';

const warn = vi.fn();

interface Node {
  content?: string;
  components?: Node[];
}

/** Every text display's content, which Discord limits to 4,000 characters per message. */
const textContent = (node: object): string => {
  const { content = '', components = [] } = node as Node;
  return content + components.map(textContent).join('');
};

beforeEach(() => {
  warn.mockClear();
  container.gambaEmojis = undefined;
  container.logger = { warn } as never;
});

const uploaded = (animated = false) =>
  gambaOutcomes.map(({ emojiName }, index) => ({ id: `${index + 1}`, name: emojiName, animated }));

const fetching = (emojis: ReturnType<typeof uploaded>) => async () => emojis.values();

describe('loadGambaEmojis', () => {
  it('uses the uploaded emoji, matching its name ignoring case', async () => {
    await loadGambaEmojis(async () => [{ id: '111', name: 'gamba4Head', animated: false }]);

    expect(outcomeEmoji('head')).toBe('<:gamba4Head:111>');
  });

  it('marks animated emojis', async () => {
    await loadGambaEmojis(async () => [{ id: '111', name: 'cpp', animated: true }]);

    expect(outcomeEmoji('cpp')).toBe('<a:cpp:111>');
  });

  it('keeps the fallback for an absent name and warns once, naming it', async () => {
    await loadGambaEmojis(fetching(uploaded().filter(({ name }) => name !== 'gambaRaa')));

    expect(outcomeEmoji('raa')).toBe('🦖');
    expect(outcomeEmoji('cpp')).toBe('<:cpp:8>');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('gambaRaa');
  });

  it('does not warn when every emoji is uploaded', async () => {
    await loadGambaEmojis(fetching(uploaded()));

    expect(warn).not.toHaveBeenCalled();
  });

  it('resolves, warns and leaves all fallbacks when the fetch fails', async () => {
    await expect(
      loadGambaEmojis(() => Promise.reject(new Error('offline'))),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    for (const { key, fallback } of gambaOutcomes) expect(outcomeEmoji(key)).toBe(fallback);
  });

  it('has eight distinct fallbacks', () => {
    expect(new Set(outcomeKeys.map(outcomeEmoji)).size).toBe(8);
  });

  it('keeps the gamba cards within Discord limits with the longest markup', async () => {
    await loadGambaEmojis(
      fetching(uploaded(true).map((emoji) => ({ ...emoji, id: '9'.repeat(20) }))),
    );
    const spin = {
      mode: 'wager',
      spinId: 1,
      reels: ['spooked', 'spooked', 'spooked'],
      evaluation: { result: 'triple', odds: 343, tier: 'ytTriple', payoutBps: 100_000 },
      bet: 10_000,
      payout: 100_000,
      potWon: 0,
      balance: 1_000_000,
      pot: 10_000,
    } as const;

    for (const card of [helpPage('gamba', '?', '1'), wagerCard('1', spin)]) {
      const text = textContent(card.toJSON());
      expect(text).toContain('<a:');
      expect(text.length).toBeLessThanOrEqual(4000);
    }
  });
});
