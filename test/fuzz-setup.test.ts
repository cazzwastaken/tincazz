import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeSetupId,
  encodeSetupId,
  type SetupAction,
  setupPages,
  setupRoutes,
} from '../src/features/setup/custom-ids.js';

const snowflake = fc.bigInt({ min: 1n, max: (1n << 64n) - 1n }).map(String);
const route = fc.constantFrom(...setupRoutes);
const action: fc.Arbitrary<SetupAction> = fc.oneof(
  fc.record({ kind: fc.constant('page' as const), page: fc.constantFrom(...setupPages) }),
  fc.record({ kind: fc.constant('channel' as const), route }),
  fc.record({ kind: fc.constant('apply' as const), route, channelId: snowflake }),
  fc.record({ kind: fc.constantFrom('route' as const, 'mode' as const, 'group' as const) }),
);

describe('setup component IDs', () => {
  it('round-trips bound controls within Discord’s 100-character limit', () => {
    fc.assert(
      fc.property(snowflake, snowflake, action, (actorId, originId, action) => {
        const encoded = encodeSetupId({ actorId, originId }, action);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeSetupId(encoded)).toEqual({ actorId, originId, action });
      }),
    );
  });

  it('rejects extra fields and unsupported versions', () => {
    fc.assert(
      fc.property(
        snowflake,
        snowflake,
        action,
        fc.string(),
        (actorId, originId, action, suffix) => {
          const encoded = encodeSetupId({ actorId, originId }, action);
          expect(decodeSetupId(`${encoded}:${suffix}`)).toBeUndefined();
          expect(decodeSetupId(encoded.replace('su:1:', 'su:2:'))).toBeUndefined();
        },
      ),
    );
  });

  it.each([
    'su:1:1:2:apply:all',
    'su:1:1:2:apply:all:xyz',
    'su:1:1:2:channel:unknown',
    'su:1:1:2:page:unknown',
  ])('rejects %s', (id) => {
    expect(decodeSetupId(id)).toBeUndefined();
  });
});
