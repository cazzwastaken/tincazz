import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeShopId, encodeShopId, type ShopId } from '../src/features/shop/index.js';

const userId = fc.stringMatching(/^[0-9]{1,20}$/);
const view = fc.stringMatching(/^[a-z][a-z0-9-]{0,23}$/);

const shopId: fc.Arbitrary<ShopId> = fc.oneof(
  fc.record({ kind: fc.constant('pick' as const), userId }),
  fc.record({
    kind: fc.constantFrom('open' as const, 'on' as const, 'off' as const),
    userId,
    view,
  }),
  fc.record({
    kind: fc.constant('buy' as const),
    userId,
    view,
    price: fc.integer({ min: 1, max: 99_999_999 }),
    token: fc.stringMatching(/^[a-z0-9.]{1,36}$/),
  }),
);

/** Values that slip past naive checks: signs, exponents, padding, markup, other alphabets. */
const nasty = fc.oneof(
  fc.constantFrom('', '-1', '+5', '1e3', '0', '007', ' 1', '１０', 'Freeze', '__proto__', 'a:b'),
  fc.string({ unit: 'binary', maxLength: 8 }),
);

describe('shop custom id fuzz', () => {
  it('round trips every valid id within 100 characters', () => {
    fc.assert(
      fc.property(shopId, (id) => {
        const encoded = encodeShopId(id);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeShopId(encoded)).toEqual(id);
      }),
      { numRuns: 1000 },
    );
  });

  it('decodes anything only to the id it came from', () => {
    const mutated = fc.tuple(shopId, fc.nat(), nasty).map(([id, index, part]) => {
      const parts = encodeShopId(id).split(':');
      parts[index % parts.length] = part;
      return parts.join(':');
    });
    fc.assert(
      fc.property(fc.oneof(mutated, fc.string({ unit: 'binary', maxLength: 100 })), (raw) => {
        const id = decodeShopId(raw);
        if (id) expect(encodeShopId(id)).toBe(raw);
      }),
      { numRuns: 2000 },
    );
  });
});
