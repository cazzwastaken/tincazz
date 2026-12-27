import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import {
  addAlwaysRole,
  alwaysRoleGuildIds,
  alwaysRoleIds,
  removeAlwaysRole,
} from '../src/features/roles/index.js';
import { testDatabase } from './support/db.js';

let db: Db;
beforeEach(() => {
  db = testDatabase();
});

describe('always-role store', () => {
  it('adds once, then reports that it exists', () => {
    expect(addAlwaysRole(db, 'g', 'r', 1)).toBe('added');
    expect(addAlwaysRole(db, 'g', 'r', 2)).toBe('exists');
    expect(alwaysRoleIds(db, 'g')).toEqual(['r']);
  });

  it('orders by creation time, then role id', () => {
    addAlwaysRole(db, 'g', 'c', 1);
    addAlwaysRole(db, 'g', 'b', 2);
    addAlwaysRole(db, 'g', 'a', 2);
    expect(alwaysRoleIds(db, 'g')).toEqual(['c', 'a', 'b']);
  });

  it('refuses the eleventh role, per guild', () => {
    for (let i = 0; i < 10; i++) expect(addAlwaysRole(db, 'g', `r${i}`, i)).toBe('added');
    expect(addAlwaysRole(db, 'g', 'r10', 10)).toBe('full');
    expect(addAlwaysRole(db, 'g', 'r0', 11)).toBe('exists');
    expect(addAlwaysRole(db, 'other', 'r0', 12)).toBe('added');
    expect(alwaysRoleIds(db, 'g')).toHaveLength(10);
  });

  it('removes only the role of that guild', () => {
    addAlwaysRole(db, 'g', 'r', 1);
    addAlwaysRole(db, 'other', 'r', 1);
    expect(removeAlwaysRole(db, 'g', 'r')).toBe(true);
    expect(removeAlwaysRole(db, 'g', 'r')).toBe(false);
    expect(alwaysRoleIds(db, 'other')).toEqual(['r']);
  });

  it('lists each guild with always-roles once', () => {
    expect(alwaysRoleGuildIds(db)).toEqual([]);
    addAlwaysRole(db, 'b', '1', 1);
    addAlwaysRole(db, 'a', '1', 1);
    addAlwaysRole(db, 'a', '2', 1);
    expect(alwaysRoleGuildIds(db)).toEqual(['a', 'b']);
  });
});
