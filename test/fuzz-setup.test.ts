import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ticketModes } from '../src/db/schema.js';
import {
  decodeSetupId,
  encodeSetupId,
  quickFeatures,
  quickPresets,
  type SetupAction,
  setupControls,
  setupPages,
  setupRoutes,
} from '../src/features/setup/custom-ids.js';

const snowflake = fc.bigInt({ min: 1n, max: (1n << 64n) - 1n }).map(String);
const route = fc.constantFrom(...setupRoutes);
const mode = fc.constantFrom(...ticketModes);
const action: fc.Arbitrary<SetupAction> = fc.oneof(
  fc.record({ kind: fc.constant('page' as const), page: fc.constantFrom(...setupPages) }),
  fc.record({ kind: fc.constant('channel' as const), route }),
  fc.record({ kind: fc.constant('apply' as const), route, channelId: snowflake }),
  fc.record({ kind: fc.constantFrom('route' as const, 'mode' as const, 'group' as const) }),
  fc.record({
    kind: fc.constantFrom('tkPanel' as const, 'tkStaff' as const, 'tkMode' as const),
    draft: fc.record({ mode, channelId: snowflake, roleId: snowflake }, { requiredKeys: ['mode'] }),
  }),
  fc.record({
    kind: fc.constantFrom(
      'qkUse' as const,
      'qkPick' as const,
      'qkLog' as const,
      'qkAi' as const,
      'qkGo' as const,
    ),
    draft: fc.record(
      {
        preset: fc.constantFrom(...quickPresets),
        features: fc.subarray([...quickFeatures]),
        logChannelId: snowflake,
        aiChannelId: snowflake,
      },
      { requiredKeys: ['features'] },
    ),
  }),
  fc.record({
    kind: fc.constant('tkCreate' as const),
    draft: fc.record({ mode, channelId: snowflake, roleId: snowflake }),
  }),
  fc.record({
    kind: fc.constantFrom('apChannel' as const, 'apPing' as const),
    draft: fc.record({ channelId: snowflake, roleId: snowflake }, { requiredKeys: [] }),
  }),
  fc.record({
    kind: fc.constant('apApply' as const),
    draft: fc.record({ channelId: snowflake, roleId: snowflake }, { requiredKeys: ['channelId'] }),
  }),
);

describe('setup component IDs', () => {
  it('round-trips bound controls within Discord’s 100-character limit', async () => {
    await fc.assert(
      fc.property(snowflake, snowflake, action, (actorId, originId, action) => {
        const encoded = encodeSetupId({ actorId, originId }, action);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeSetupId(encoded)).toEqual({ actorId, originId, action });
      }),
    );
  });

  it('rejects extra fields and unsupported versions', async () => {
    await fc.assert(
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

  it('decodes only IDs it would encode itself, into a known control', async () => {
    const kinds = Object.keys(setupControls);
    const token = fc.constantFrom(
      '',
      '7',
      '42',
      'x',
      't',
      'c',
      'all',
      'mod',
      'tickets',
      'thread',
      'f',
      'v',
    );
    await fc.assert(
      fc.property(
        fc.constantFrom(...kinds, 'unknown'),
        fc.array(token, { maxLength: 4 }),
        (kind, args) => {
          const id = ['su:1:9:42', kind, ...args].join(':');
          const decoded = decodeSetupId(id);
          if (!decoded) return;
          expect(encodeSetupId(decoded, decoded.action)).toBe(id);
          expect(Object.keys(setupControls)).toContain(decoded.action.kind);
        },
      ),
    );
  });

  it.each([
    'su:1:1:2:apply:all',
    'su:1:1:2:apply:all:xyz',
    'su:1:1:2:channel:unknown',
    'su:1:1:2:page:unknown',
    // A Create button needs both the channel and the staff role, in a known mode.
    'su:1:1:2:tkCreate:t::5',
    'su:1:1:2:tkCreate:t:4:',
    'su:1:1:2:tkPanel:x::',
    'su:1:1:2:tkPanel:thread::',
    'su:1:1:2:tkStaff:t:4',
    'su:1:1:2:tkMode:c:4:5x',
    // An appeals button needs the channel; the ping role is optional.
    'su:1:1:2:apApply::5',
    'su:1:1:2:apPing:abc:',
    'su:1:1:2:apChannel:4',
    // A quick draft needs a known server kind (or none), a feature digit and both channel fields.
    'su:1:1:2:qkGo:x:1::',
    'su:1:1:2:qkGo:f:w::',
    'su:1:1:2:qkGo:f:::',
    'su:1:1:2:qkGo:f:01::',
    'su:1:1:2:qkGo:f:1:',
    'su:1:1:2:qkLog:f:1:abc:',
  ])('rejects %s', (id) => {
    expect(decodeSetupId(id)).toBeUndefined();
  });

  it.each([
    ['su:1:1:2:tkPanel:t::', { kind: 'tkPanel', draft: { mode: 'thread' } }],
    [
      'su:1:1:2:tkCreate:c:4:5',
      { kind: 'tkCreate', draft: { mode: 'channel', channelId: '4', roleId: '5' } },
    ],
    ['su:1:1:2:apPing:4:', { kind: 'apPing', draft: { channelId: '4' } }],
    ['su:1:1:2:apApply:4:', { kind: 'apApply', draft: { channelId: '4' } }],
  ] as const)('decodes %s', (id, action) => {
    expect(decodeSetupId(id)).toStrictEqual({ actorId: '1', originId: '2', action });
  });
});
