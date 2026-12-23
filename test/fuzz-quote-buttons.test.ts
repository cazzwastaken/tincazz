import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { limits } from '../src/features/imaging/config.js';
import { decodeCaptionModalId } from '../src/features/imaging/custom-ids.js';
import {
  decodeRestyleButton,
  encodeRestyleButton,
  type RestyleButton,
  restyledTheme,
  restyleRow,
  takeRestyleSlot,
  trackedRestylers,
} from '../src/features/imaging/quote-buttons.js';
import { nextQuoteTheme, quoteThemeNames } from '../src/features/imaging/quote-themes.js';

const snowflake = fc.bigInt({ min: 10n ** 16n, max: 10n ** 20n - 1n }).map(String);

const button: fc.Arbitrary<RestyleButton> = fc.record({
  action: fc.constantFrom('next', 'random'),
  theme: fc.constantFrom(...quoteThemeNames),
  chain: fc.integer({ min: 1, max: limits.quoteChainMessages }),
  channelId: snowflake,
  messageId: snowflake,
  userId: snowflake,
});

describe('restyle button custom IDs', () => {
  it('round-trips every state and fits in 100 characters', async () => {
    await fc.assert(
      fc.property(button, (state) => {
        const id = encodeRestyleButton(state);
        expect(id.length).toBeLessThanOrEqual(100);
        expect(decodeRestyleButton(id)).toEqual(state);
        // never mistaken for another imaging ID
        expect(decodeCaptionModalId(id)).toBeNull();
      }),
    );
  });

  it('never throws, and decodes only well-formed IDs', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (raw) => {
        const decoded = decodeRestyleButton(raw);
        if (decoded) expect(encodeRestyleButton(decoded)).toBe(raw);
      }),
    );
  });

  it('refuses a changed field', () => {
    const valid = 'qr:n:sunset:3:300000000000000000:400000000000000000:500000000000000000';
    expect(decodeRestyleButton(valid)).not.toBeNull();
    for (const bad of [
      'qr:x:sunset:3:300000000000000000:400000000000000000:500000000000000000',
      'qr:n:rainbow:3:300000000000000000:400000000000000000:500000000000000000',
      'qr:n:constructor:3:300000000000000000:400000000000000000:500000000000000000',
      'qr:n:sunset:0:300000000000000000:400000000000000000:500000000000000000',
      'qr:n:sunset:6:300000000000000000:400000000000000000:500000000000000000',
      'qr:n:sunset:03:300000000000000000:400000000000000000:500000000000000000',
      'qr:n:sunset:3:3000:400000000000000000:500000000000000000',
      'qr:n:sunset:3:300000000000000000:400000000000000000',
      `${valid}:extra`,
      `cap:${valid}`,
      'cap:400000000000000000',
    ]) {
      expect(decodeRestyleButton(bad), bad).toBeNull();
    }
  });

  it('a one-character change decodes to a state that re-encodes to it, or to nothing', async () => {
    await fc.assert(
      fc.property(button, fc.nat(), fc.string({ minLength: 1, maxLength: 1 }), (state, at, c) => {
        const id = encodeRestyleButton(state);
        const i = at % id.length;
        const mutated = `${id.slice(0, i)}${c}${id.slice(i + 1)}`;
        const decoded = decodeRestyleButton(mutated);
        if (decoded) expect(encodeRestyleButton(decoded)).toBe(mutated);
      }),
    );
  });
});

describe('restyledTheme', () => {
  it('goes to the next theme, or a random other one', async () => {
    await fc.assert(
      fc.property(button, fc.double({ min: 0, max: 0.999999, noNaN: true }), (state, r) => {
        const theme = restyledTheme(state, () => r);
        if (state.action === 'next') expect(theme).toBe(nextQuoteTheme(state.theme));
        else expect(theme).not.toBe(state.theme);
      }),
    );
  });
});

describe('restyleRow', () => {
  it('has both buttons for the same quote, naming the next theme', () => {
    const state = {
      theme: 'classic' as const,
      chain: 1,
      channelId: '300000000000000000',
      messageId: '400000000000000000',
      userId: '500000000000000000',
    };
    const row = restyleRow(state).toJSON();
    const ids = row.components.map((c) => ('custom_id' in c ? c.custom_id : ''));
    expect(ids.map(decodeRestyleButton)).toEqual([
      { ...state, action: 'next' },
      { ...state, action: 'random' },
    ]);
    const labels = row.components.map((c) => ('label' in c ? c.label : ''));
    expect(labels[0]).toBe('Next: Light');
  });
});

describe('takeRestyleSlot', () => {
  it('allows one restyle per person per cooldown', () => {
    const now = 1_000_000;
    expect(takeRestyleSlot('800000000000000001', now)).toBe(true);
    expect(takeRestyleSlot('800000000000000001', now + limits.quoteRestyleCooldownMs - 1)).toBe(
      false,
    );
    expect(takeRestyleSlot('800000000000000002', now + 1)).toBe(true);
    expect(takeRestyleSlot('800000000000000001', now + limits.quoteRestyleCooldownMs)).toBe(true);
  });

  it('drops people once their cooldown is over', () => {
    const start = 2_000_000;
    for (let i = 0; i < 1500; i++) {
      const user = `9000000000000${String(i).padStart(5, '0')}`;
      expect(takeRestyleSlot(user, start + i * limits.quoteRestyleCooldownMs)).toBe(true);
    }
    expect(trackedRestylers()).toBe(1);
  });

  it('tracks a bounded number of people however many restyle at once', () => {
    const now = 10_000_000_000;
    for (let i = 0; i < 6000; i++)
      takeRestyleSlot(`91000000000000${String(i).padStart(4, '0')}`, now);
    expect(trackedRestylers()).toBeLessThanOrEqual(5000);
    // the most recent ones are still held to their cooldown
    expect(takeRestyleSlot('910000000000005999', now + 1)).toBe(false);
  });

  it('matches a model of one restyle per cooldown per person', async () => {
    let clock = 20_000_000_000;
    await fc.assert(
      fc.property(
        fc.array(fc.record({ user: fc.integer({ min: 0, max: 4 }), wait: fc.nat({ max: 4000 }) }), {
          maxLength: 60,
        }),
        (steps) => {
          clock += 1_000_000;
          const last = new Map<number, number>();
          for (const { user, wait } of steps) {
            clock += wait;
            const before = last.get(user);
            const expected =
              before === undefined || clock - before >= limits.quoteRestyleCooldownMs;
            expect(takeRestyleSlot(`92000000000000000${user}`, clock)).toBe(expected);
            if (expected) last.set(user, clock);
          }
        },
      ),
    );
  });
});
