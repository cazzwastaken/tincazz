import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import {
  antinukeLimits,
  antinukePermissions,
  antinukeSettings,
  beginQuarantine,
  endQuarantine,
  heldBackRoleIds,
  isQuarantined,
  isTrusted,
  markQuarantineRoleAttempt,
  quarantinedUsers,
  quarantineRoles,
  setAntinukeSettings,
  setQuarantineRoleStatus,
  trust,
  trustedIds,
  untrust,
} from '../src/features/antinuke/index.js';
import { purgeGuild } from '../src/features/guilds/index.js';
import { dangerousPermissions } from '../src/features/settings/config.js';
import { testDatabase } from './support/db.js';

let db: Db;
beforeEach(() => {
  db = testDatabase();
});

describe('the permissions quarantine takes', () => {
  it('are exactly those auto-roles and always-roles refuse, so neither hands one back', () => {
    expect(antinukePermissions).toBe(dangerousPermissions);
  });
});

describe('anti-nuke settings', () => {
  it('is off with the defaults until enabled, and returns the previous settings', () => {
    expect(antinukeSettings(db, 'g')).toEqual({
      enabled: false,
      threshold: 5,
      windowSeconds: 60,
      mode: 'quarantine',
    });
    const next = { enabled: true, threshold: 3, windowSeconds: 30, mode: 'alert' } as const;
    expect(setAntinukeSettings(db, 'g', next, 1).enabled).toBe(false);
    expect(antinukeSettings(db, 'g')).toEqual(next);
    expect(antinukeSettings(db, 'other').enabled).toBe(false);
  });
});

describe('trusted IDs', () => {
  it('adds once, removes, and stops at the limit', () => {
    expect(trust(db, 'g', 'u1', 1)).toBe('added');
    expect(trust(db, 'g', 'u1', 2)).toBe('already');
    expect(isTrusted(db, 'g', 'u1')).toBe(true);
    expect(isTrusted(db, 'other', 'u1')).toBe(false);
    for (let i = 2; i <= antinukeLimits.maxTrusted; i++) trust(db, 'g', `u${i}`, i);
    expect(trustedIds(db, 'g')).toHaveLength(antinukeLimits.maxTrusted);
    expect(trust(db, 'g', 'extra', 100)).toBe('full');
    expect(untrust(db, 'g', 'u1')).toBe(true);
    expect(untrust(db, 'g', 'u1')).toBe(false);
    expect(trust(db, 'g', 'extra', 101)).toBe('added');
  });
});

describe('quarantines', () => {
  it('holds back attempts, not plans, until it knows whether they succeeded', () => {
    beginQuarantine(db, { guildId: 'g', userId: 'u', roleIds: ['r1', 'r2', 'r3'], now: 1 });
    expect(isQuarantined(db, 'g', 'u')).toBe(true);
    expect(heldBackRoleIds(db, 'g', 'u')).toEqual(new Set());
    for (const roleId of ['r1', 'r2', 'r3']) {
      markQuarantineRoleAttempt(db, { guildId: 'g', userId: 'u', roleId }, 1);
    }
    expect(heldBackRoleIds(db, 'g', 'u')).toEqual(new Set(['r1', 'r2', 'r3']));
    setQuarantineRoleStatus(db, { guildId: 'g', userId: 'u', roleId: 'r1' }, 'removed');
    setQuarantineRoleStatus(db, { guildId: 'g', userId: 'u', roleId: 'r2' }, 'refused');
    setQuarantineRoleStatus(db, { guildId: 'g', userId: 'u', roleId: 'r3' }, 'unknown');
    expect(quarantineRoles(db, 'g', 'u')).toEqual([
      { roleId: 'r1', status: 'removed' },
      { roleId: 'r2', status: 'refused' },
      { roleId: 'r3', status: 'unknown' },
    ]);
    // A refused role stayed with the member: nothing to hold back.
    expect(heldBackRoleIds(db, 'g', 'u')).toEqual(new Set(['r1', 'r3']));
  });

  it('keeps previous outcomes when a second quarantine plans a new removal', () => {
    beginQuarantine(db, { guildId: 'g', userId: 'u', roleIds: [], now: 1 });
    expect(isQuarantined(db, 'g', 'u')).toBe(true);
    expect(quarantinedUsers(db, 'g')).toEqual(['u']);
    beginQuarantine(db, { guildId: 'g', userId: 'u', roleIds: ['r1'], now: 2 });
    setQuarantineRoleStatus(db, { guildId: 'g', userId: 'u', roleId: 'r1' }, 'refused');
    beginQuarantine(db, { guildId: 'g', userId: 'u', roleIds: ['r1'], now: 3 });
    expect(quarantineRoles(db, 'g', 'u')).toEqual([{ roleId: 'r1', status: 'refused' }]);
    markQuarantineRoleAttempt(db, { guildId: 'g', userId: 'u', roleId: 'r1' }, 3);
    expect(quarantineRoles(db, 'g', 'u')).toEqual([{ roleId: 'r1', status: 'attempted' }]);
  });

  it('starts another attempt only from an outcome that is settled', () => {
    const key = { guildId: 'g', userId: 'u', roleId: 'r1' };
    beginQuarantine(db, { guildId: 'g', userId: 'u', roleIds: ['r1'], now: 1 });
    expect(markQuarantineRoleAttempt(db, key, 1)).toBe(true);
    expect(markQuarantineRoleAttempt(db, key, 2)).toBe(false);
    setQuarantineRoleStatus(db, key, 'unknown');
    expect(markQuarantineRoleAttempt(db, key, 3)).toBe(false);
    setQuarantineRoleStatus(db, key, 'removed');
    expect(markQuarantineRoleAttempt(db, key, 4)).toBe(true);
    // Dated by the last removal, which is what a rejoin is compared with.
    expect(heldBackRoleIds(db, 'g', 'u', 4)).toEqual(new Set(['r1']));
  });

  it('ends a quarantine with its roles, and only in its server', () => {
    beginQuarantine(db, { guildId: 'g', userId: 'u', roleIds: ['r1'], now: 1 });
    beginQuarantine(db, { guildId: 'h', userId: 'u', roleIds: ['r1'], now: 1 });
    expect(endQuarantine(db, 'g', 'u')).toBe(true);
    expect(endQuarantine(db, 'g', 'u')).toBe(false);
    expect(isQuarantined(db, 'g', 'u')).toBe(false);
    expect(quarantineRoles(db, 'g', 'u')).toEqual([]);
    expect(isQuarantined(db, 'h', 'u')).toBe(true);
  });

  it('is deleted with a departed server', () => {
    trust(db, 'g', 'u', 1);
    beginQuarantine(db, { guildId: 'g', userId: 'u', roleIds: ['r1'], now: 1 });
    purgeGuild(db, 'g');
    expect(trustedIds(db, 'g')).toEqual([]);
    expect(isQuarantined(db, 'g', 'u')).toBe(false);
    expect(quarantineRoles(db, 'g', 'u')).toEqual([]);
  });
});
