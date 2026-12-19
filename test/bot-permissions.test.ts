import { readFileSync } from 'node:fs';
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  botPermissionBits,
  botPermissions,
  inviteUrl,
  missingBotPermissions,
  missingByArea,
  permissionAreas,
} from '../src/features/install/index.js';
import { missingModerationPermissions } from '../src/features/moderation/permissions.js';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

/** A README section, from its level-2 heading to the next one. */
function readmeSection(heading: string) {
  const start = readme.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`README has no "${heading}" section`);
  const end = readme.indexOf('\n## ', start + 1);
  return readme.slice(start, end === -1 ? undefined : end);
}

describe('bot permissions', () => {
  it('lists each permission once, under its own name, and never Administrator', () => {
    expect(new Set(botPermissions.map(({ bit }) => bit)).size).toBe(botPermissions.length);
    expect(new Set(botPermissions.map(({ name }) => name)).size).toBe(botPermissions.length);
    expect(botPermissionBits & PermissionFlagsBits.Administrator).toBe(0n);
    for (const { areas } of botPermissions) expect(areas.length).toBeGreaterThan(0);
  });

  it('builds an invite link with both scopes that grants every permission the bot checks', () => {
    const url = new URL(inviteUrl('1234'));
    expect(`${url.origin}${url.pathname}`).toBe('https://discord.com/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe('1234');
    expect(url.searchParams.get('scope')).toBe('bot applications.commands');
    const granted = new PermissionsBitField(BigInt(url.searchParams.get('permissions') ?? '0'));
    expect(missingBotPermissions(granted)).toEqual([]);
    expect(missingModerationPermissions(granted)).toEqual([]);
  });

  it('matches the README: the invite integer and one table row per permission, in order', () => {
    const section = readmeSection('Add it to your server');
    const integers = [...readme.matchAll(/permissions=(\d+)/g)].map(([, digits]) =>
      BigInt(digits ?? ''),
    );
    expect(integers.length).toBeGreaterThan(0);
    for (const integer of integers) expect(integer).toBe(botPermissionBits);
    expect(section).toContain(`\`${botPermissionBits}\``);
    const rows = [...section.matchAll(/^ *\| \*\*(.+?)\*\* +\|/gm)].map(([, name]) => name);
    expect(rows).toEqual(botPermissions.map(({ name }) => name));
  });

  it('includes every permission a moderation tool checks, under the same name', () => {
    const asked = new Set<bigint>();
    missingModerationPermissions({
      has: (bit) => {
        asked.add(bit);
        return true;
      },
    });
    expect(asked.size).toBeGreaterThan(0);
    for (const bit of asked) {
      const source = botPermissions.find((permission) => permission.bit === bit);
      expect(source, `permission bit ${bit}`).toBeDefined();
      const missing = missingModerationPermissions({ has: (other) => other !== bit });
      expect(missing.map(({ name }) => name)).toEqual([source?.name]);
    }
  });

  it('groups missing permissions by what they block, in area order, leaving out the rest', () => {
    const granted = new PermissionsBitField(botPermissionBits).remove(
      PermissionFlagsBits.ManageRoles,
      PermissionFlagsBits.EmbedLinks,
    );
    const missing = missingBotPermissions(granted);
    expect(missing.map(({ name }) => name)).toEqual(['Embed Links', 'Manage Roles']);
    expect(missingByArea(missing)).toEqual([
      { area: 'moderation', label: permissionAreas.moderation, names: ['Manage Roles'] },
      { area: 'protection', label: permissionAreas.protection, names: ['Manage Roles'] },
      { area: 'members', label: permissionAreas.members, names: ['Manage Roles'] },
      {
        area: 'community',
        label: permissionAreas.community,
        names: ['Embed Links', 'Manage Roles'],
      },
    ]);
    expect(missingByArea([])).toEqual([]);
  });

  it('counts Administrator as every permission', () => {
    expect(
      missingBotPermissions(new PermissionsBitField(PermissionFlagsBits.Administrator)),
    ).toEqual([]);
  });
});
