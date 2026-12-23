import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeGiveawayId,
  encodeGiveawayId,
  type GiveawayCustomId,
} from '../src/features/giveaways/custom-ids.js';

const guildId = fc
  .tuple(fc.integer({ min: 1, max: 9 }), fc.stringMatching(/^\d{16,19}$/))
  .map(([first, rest]) => `${first}${rest}`);
const giveawayId = fc.integer({ min: 1, max: 999_999_999 });

const giveawayIds: fc.Arbitrary<GiveawayCustomId> = fc.oneof(
  fc.record({
    kind: fc.constantFrom('enter' as const, 'leave' as const, 'details' as const, 'claim' as const),
    guildId,
    giveawayId,
  }),
  fc.record({ kind: fc.constant('entrants' as const), guildId, giveawayId }),
  fc.record({
    kind: fc.constant('entrants' as const),
    guildId,
    giveawayId,
    page: fc.integer({ min: 0, max: 999_999 }),
  }),
);

/** IDs built from the pieces of real ones, so the fuzzer reaches the deeper checks. */
const nearIds = fc
  .array(
    fc.oneof(
      fc.constantFrom('gw', 'e', 'l', 'p', 'd', 'c', 'x', '0', '-1', '01', '1e3', ' 1', ''),
      guildId,
      fc.integer({ min: -5, max: 2_000_000_000 }).map(String),
      fc.string({ maxLength: 4 }),
    ),
    { maxLength: 7 },
  )
  .map((parts) => parts.join(':'));

describe('giveaway custom IDs', () => {
  it('decodes what it encodes, within Discord’s 100 characters', async () => {
    await fc.assert(
      fc.property(giveawayIds, (id) => {
        const encoded = encodeGiveawayId(id);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeGiveawayId(encoded)).toEqual(id);
      }),
    );
  });

  it('never throws, and accepts only IDs it would encode itself', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), nearIds), (raw) => {
        const decoded = decodeGiveawayId(raw);
        if (decoded !== null) expect(encodeGiveawayId(decoded)).toBe(raw);
      }),
      { numRuns: 500 },
    );
  });

  it('refuses extra parts, pages on other buttons, bad numbers and other prefixes', () => {
    const guild = '123456789012345678';
    expect(decodeGiveawayId(`gw:e:${guild}:3`)).toEqual({
      kind: 'enter',
      guildId: guild,
      giveawayId: 3,
    });
    expect(decodeGiveawayId(`gw:p:${guild}:3:0`)).toEqual({
      kind: 'entrants',
      guildId: guild,
      giveawayId: 3,
      page: 0,
    });
    for (const bad of [
      `gw:e:${guild}:3:0`,
      `gw:c:${guild}:3:1`,
      `gw:p:${guild}:3:-1`,
      `gw:p:${guild}:3:01`,
      `gw:p:${guild}:3:1:2`,
      `gw:e:${guild}:0`,
      `gw:e:${guild}:-3`,
      `gw:e:${guild}:1e3`,
      `gw:e:${guild}:1234567890`,
      `gw:x:${guild}:3`,
      'gw:e:12:3',
      `gw:e:0${guild.slice(1)}:3`,
      `tk:e:${guild}:3`,
      `gw:e:${guild}`,
      '',
    ]) {
      expect(decodeGiveawayId(bad), bad).toBeNull();
    }
  });
});
