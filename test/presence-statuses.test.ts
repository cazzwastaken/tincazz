import { ActivityType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { spins } from '../src/db/schema.js';
import { buildStatuses, readSpinsToday, spinsTodayReader } from '../src/features/presence/index.js';

const now = Date.UTC(2026, 9, 24, 15, 0, 0);
const hints = [
  { type: ActivityType.Playing, text: '/help for commands' },
  { type: ActivityType.Playing, text: '/gamba to spin' },
];

describe('buildStatuses', () => {
  it('leaves out the spin line when nobody has spun', () => {
    expect(buildStatuses({ servers: 1, spinsToday: 0 })).toEqual([
      { type: ActivityType.Watching, text: '1 server' },
      ...hints,
    ]);
  });

  it('shows the server and spin totals with separators', () => {
    expect(buildStatuses({ servers: 12, spinsToday: 1_200 })).toEqual([
      { type: ActivityType.Watching, text: '12 servers' },
      { type: ActivityType.Watching, text: '1,200 spins today' },
      ...hints,
    ]);
  });

  it('uses the singular for one spin', () => {
    expect(buildStatuses({ servers: 2, spinsToday: 1 })[1]?.text).toBe('1 spin today');
  });
});

describe('readSpinsToday', () => {
  it('counts spins from every guild since 00:00 UTC', () => {
    const db = openDatabase(':memory:');
    expect(readSpinsToday(db, now)).toBe(0);
    const spin = { userId: '7', mode: 'wager', reels: 'a', result: 'none', bet: 1 } as const;
    const startOfDay = Date.UTC(2026, 9, 24);
    db.insert(spins)
      .values([
        { ...spin, guildId: '1', createdAt: startOfDay },
        { ...spin, guildId: '2', createdAt: now },
        { ...spin, guildId: '1', createdAt: startOfDay - 1 },
      ])
      .run();
    expect(readSpinsToday(db, now)).toBe(2);
  });
});

describe('spinsTodayReader', () => {
  const spin = { guildId: '1', userId: '7', mode: 'wager', reels: 'a', result: 'none', bet: 1 };
  const add = (db: ReturnType<typeof openDatabase>, createdAt: number) =>
    db
      .insert(spins)
      .values({ ...spin, createdAt } as typeof spins.$inferInsert)
      .run();

  it('counts again only after the refresh time', () => {
    const db = openDatabase(':memory:');
    const read = spinsTodayReader(300_000);
    add(db, now);
    expect(read(db, now)).toBe(1);
    add(db, now + 1);
    expect(read(db, now + 299_999)).toBe(1);
    expect(read(db, now + 300_000)).toBe(2);
  });

  it('counts again when the UTC day changes', () => {
    const db = openDatabase(':memory:');
    const read = spinsTodayReader(300_000);
    const beforeMidnight = Date.UTC(2026, 9, 24, 23, 59, 0);
    add(db, beforeMidnight);
    expect(read(db, beforeMidnight)).toBe(1);
    expect(read(db, beforeMidnight + 60_000)).toBe(0);
  });

  it('counts again for another database, or when the clock went back', () => {
    const db = openDatabase(':memory:');
    const read = spinsTodayReader(300_000);
    add(db, now);
    expect(read(db, now)).toBe(1);
    expect(read(openDatabase(':memory:'), now + 1)).toBe(0);
    expect(read(db, now + 2)).toBe(1);
    add(db, now - 5);
    expect(read(db, now + 1)).toBe(2);
  });
});
