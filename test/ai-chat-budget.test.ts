import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import {
  claimBudgetNotice,
  release,
  reserve,
  settle,
  spentToday,
  utcDay,
} from '../src/features/ai-chat/index.js';
import { testDatabase } from './support/db.js';

const noon = Date.UTC(2026, 0, 5, 12);
const nextDay = Date.UTC(2026, 0, 6, 0, 0, 1);
let db: Db;

beforeEach(() => {
  db = testDatabase();
});

describe('utcDay', () => {
  it('uses the UTC date, not the local one', () => {
    expect(utcDay(Date.UTC(2026, 0, 5, 23, 59, 59, 999))).toBe('2026-01-05');
    expect(utcDay(Date.UTC(2026, 0, 6))).toBe('2026-01-06');
  });
});

describe('reserve and settle', () => {
  it('holds an amount that fits and refuses one that would pass the cap', () => {
    expect(reserve(db, noon, 600, 1000)).toEqual({ day: '2026-01-05', amount: 600 });
    expect(spentToday(db, noon)).toBe(600);
    expect(reserve(db, noon, 401, 1000)).toBeUndefined();
    expect(spentToday(db, noon)).toBe(600);
    expect(reserve(db, noon, 400, 1000)).toBeDefined();
    expect(spentToday(db, noon)).toBe(1000);
  });

  it('settles to the real cost, freeing what was not used', () => {
    const held = reserve(db, noon, 600, 1000);
    settle(db, held as never, 150);
    expect(spentToday(db, noon)).toBe(150);
  });

  it('bills a call that cost more than reserved, and keeps later calls under the cap', () => {
    const held = reserve(db, noon, 100, 1000);
    settle(db, held as never, 950);
    expect(spentToday(db, noon)).toBe(950);
    expect(reserve(db, noon, 100, 1000)).toBeUndefined();
  });

  it('gives a released reservation back in full', () => {
    const held = reserve(db, noon, 600, 1000);
    release(db, held as never);
    expect(spentToday(db, noon)).toBe(0);
  });

  it('never goes below zero', () => {
    const held = reserve(db, noon, 100, 1000) as never;
    release(db, held);
    release(db, held);
    expect(spentToday(db, noon)).toBe(0);
  });

  it('refuses an amount above the cap even when nothing is spent', () => {
    expect(reserve(db, noon, 1001, 1000)).toBeUndefined();
  });

  it('keeps a whole-USD cap exact in pico-USD', () => {
    const cap = 1e12;
    expect(reserve(db, noon, cap - 1, cap)).toBeDefined();
    expect(reserve(db, noon, 1, cap)).toBeDefined();
    expect(reserve(db, noon, 1, cap)).toBeUndefined();
    expect(spentToday(db, noon)).toBe(cap);
  });
});

describe('rollover', () => {
  it('starts each UTC day with an empty budget', () => {
    reserve(db, noon, 1000, 1000);
    expect(reserve(db, noon, 1, 1000)).toBeUndefined();
    expect(reserve(db, nextDay, 1000, 1000)).toEqual({ day: '2026-01-06', amount: 1000 });
    expect(spentToday(db, noon)).toBe(1000);
  });

  it('settles a call that ran past midnight against the day it reserved', () => {
    const held = reserve(db, noon, 800, 1000);
    reserve(db, nextDay, 300, 1000);
    settle(db, held as never, 100);
    expect(spentToday(db, noon)).toBe(100);
    expect(spentToday(db, nextDay)).toBe(300);
  });
});

describe('claimBudgetNotice', () => {
  it('lets exactly one caller per day post the notice', () => {
    expect([
      claimBudgetNotice(db, noon),
      claimBudgetNotice(db, noon),
      claimBudgetNotice(db, noon),
    ]).toEqual([true, false, false]);
    expect(claimBudgetNotice(db, nextDay)).toBe(true);
  });

  it('keeps every later reservation refused for the rest of the day', () => {
    const held = reserve(db, noon, 800, 1000);
    expect(reserve(db, noon, 800, 1000)).toBeUndefined();
    expect(claimBudgetNotice(db, noon)).toBe(true);
    // The first call settles for far less, which would leave room for a small one.
    settle(db, held as never, 10);
    expect(reserve(db, noon, 100, 1000)).toBeUndefined();
    expect(spentToday(db, noon)).toBe(10);
    // The next UTC day starts clean.
    expect(reserve(db, nextDay, 100, 1000)).toBeDefined();
  });

  it('survives a reservation on the same day', () => {
    reserve(db, noon, 10, 1000);
    expect(claimBudgetNotice(db, noon)).toBe(true);
    expect(claimBudgetNotice(db, noon)).toBe(false);
    expect(spentToday(db, noon)).toBe(10);
  });
});

describe('concurrent reservations', () => {
  it('never reserves more than the cap however many callers race', () => {
    const results = Array.from({ length: 50 }, () => reserve(db, noon, 100, 1000));
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(spentToday(db, noon)).toBe(1000);
  });

  it('still never passes the cap when reservations settle in between', async () => {
    const granted: ReturnType<typeof reserve>[] = [];
    await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        await new Promise((resolve) => setTimeout(resolve, i % 5));
        const held = reserve(db, noon, 100, 1000);
        granted.push(held);
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (held) settle(db, held, 100);
      }),
    );
    expect(spentToday(db, noon)).toBeLessThanOrEqual(1000);
    expect(granted.filter(Boolean).length).toBeLessThanOrEqual(10);
  });
});
