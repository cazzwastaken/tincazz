import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeRolePanelId,
  decodeRolePanelValue,
  encodeRolePanelId,
  type RolePanelCustomId,
} from '../src/features/role-panels/custom-ids.js';

const snowflake = fc
  .tuple(fc.integer({ min: 1, max: 9 }), fc.stringMatching(/^\d{16,19}$/))
  .map(([first, rest]) => `${first}${rest}`);
const panelId = fc.integer({ min: 1, max: 999_999_999 });
const panelIds: fc.Arbitrary<RolePanelCustomId> = fc.oneof(
  fc.record({
    kind: fc.constant('button' as const),
    guildId: snowflake,
    panelId,
    roleId: snowflake,
  }),
  fc.record({ kind: fc.constant('menu' as const), guildId: snowflake, panelId }),
);

describe('role panel custom IDs', () => {
  it('decodes what it encodes, within 100 characters', async () => {
    await fc.assert(
      fc.property(panelIds, (id) => {
        const encoded = encodeRolePanelId(id);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeRolePanelId(encoded)).toEqual(id);
      }),
    );
  });

  it('never throws, and accepts only what it would write itself', async () => {
    const part = fc.oneof(
      fc.string(),
      snowflake,
      fc.constantFrom('rp', 'b', 's', '', '0', '01', '-1', '1e3', '1', ' 1'),
    );
    const near = fc.array(part, { maxLength: 6 }).map((parts) => `rp:${parts.join(':')}`);
    await fc.assert(
      fc.property(fc.oneof(fc.string(), near), (raw) => {
        const decoded = decodeRolePanelId(raw);
        if (decoded) expect(encodeRolePanelId(decoded)).toBe(raw);
      }),
    );
  });

  it('refuses extra parts, missing roles, zero panels and other prefixes', () => {
    const guild = '123456789012345678';
    const role = '223456789012345678';
    expect(decodeRolePanelId(`rp:b:${guild}:1:${role}`)).toEqual({
      kind: 'button',
      guildId: guild,
      panelId: 1,
      roleId: role,
    });
    for (const raw of [
      `rp:b:${guild}:1:${role}:1`,
      `rp:b:${guild}:1`,
      `rp:s:${guild}:1:${role}`,
      `rp:s:${guild}:0`,
      `rp:x:${guild}:1`,
      `tk:s:${guild}:1`,
      `rp:b:12:1:${role}`,
      `rp:b:${guild}:1:@everyone`,
    ]) {
      expect(decodeRolePanelId(raw), raw).toBeUndefined();
    }
  });

  it('reads a menu value as a role ID only', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), snowflake), (value) => {
        const roleId = decodeRolePanelValue(value);
        if (roleId !== undefined) expect(roleId).toMatch(/^\d{17,20}$/);
      }),
    );
    expect(decodeRolePanelValue(undefined)).toBeUndefined();
  });
});
