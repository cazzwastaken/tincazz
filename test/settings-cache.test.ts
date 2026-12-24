import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db/index.js';
import { guildSettings } from '../src/db/schema.js';
import { purgeGuild } from '../src/features/guilds/index.js';
import {
  clearHallChannelEverywhere,
  hallSettings,
  setHallChannel,
  setHallThreshold,
} from '../src/features/halloffame/index.js';
import {
  clearHoneypot,
  clearHoneypotChannelEverywhere,
  honeypot,
  incrementKicks,
  isHoneypotChannel,
  setHoneypot,
} from '../src/features/honeypot/index.js';
import { cachedGuildSettings, settingsCacheLimit } from '../src/features/settings/cache.js';
import { guildPrefix, setStoredPrefix, storedPrefix } from '../src/features/settings/prefix.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';

let db: Db;

beforeEach(() => {
  db = testDatabase();
});

/** How many rows were asked of the database while `run` ran: a cached read asks for none. */
function reads(run: () => void): number {
  const statement = Object.getPrototypeOf(db.$client.prepare('select 1'));
  const get = vi.spyOn(statement, 'get');
  try {
    run();
    return get.mock.calls.length;
  } finally {
    get.mockRestore();
  }
}

describe('cachedGuildSettings', () => {
  it('reads a server once and then answers from memory', () => {
    setStoredPrefix(db, 'g', '!', 1);
    expect(cachedGuildSettings(db, 'g')?.commandPrefix).toBe('!');
    expect(
      reads(() => {
        expect(storedPrefix(db, 'g')).toBe('!');
        expect(guildPrefix(db, 'g', '?')).toBe('!');
        expect(honeypot(db, 'g')).toEqual({ kicks: 0 });
        expect(isHoneypotChannel(db, 'g', 'c')).toBe(false);
        expect(hallSettings(db, 'g').channelId).toBeUndefined();
      }),
    ).toBe(0);
  });

  it('remembers that a server has no row', () => {
    cachedGuildSettings(db, 'another');
    expect(reads(() => expect(cachedGuildSettings(db, 'none')).toBeUndefined())).toBe(1);
    expect(reads(() => expect(cachedGuildSettings(db, 'none')).toBeUndefined())).toBe(0);
    setStoredPrefix(db, 'none', '$', 1);
    expect(storedPrefix(db, 'none')).toBe('$');
  });

  it('hands out a frozen row', () => {
    setStoredPrefix(db, 'g', '!', 1);
    expect(Object.isFrozen(cachedGuildSettings(db, 'g'))).toBe(true);
  });

  it('sees every setter of the fields the hot paths read', () => {
    expect(storedPrefix(db, 'g')).toBeUndefined();
    setStoredPrefix(db, 'g', '!', 1);
    expect(storedPrefix(db, 'g')).toBe('!');
    setStoredPrefix(db, 'g', null, 2);
    expect(storedPrefix(db, 'g')).toBeUndefined();

    expect(honeypot(db, 'g').channelId).toBeUndefined();
    setHoneypot(db, 'g', 'trap', 'card', 3);
    expect(isHoneypotChannel(db, 'g', 'trap')).toBe(true);
    expect(incrementKicks(db, 'g', 4)).toBe(1);
    expect(honeypot(db, 'g')).toEqual({
      channelId: 'trap',
      messageId: 'card',
      kicks: 1,
      lastCaughtAt: 4,
    });
    clearHoneypot(db, 'g', 5);
    expect(isHoneypotChannel(db, 'g', 'trap')).toBe(false);
    setHoneypot(db, 'g', 'trap', 'card', 6);
    expect(honeypot(db, 'g').channelId).toBe('trap');
    expect(clearHoneypotChannelEverywhere(db, 'trap', 7)).toEqual(['g']);
    expect(honeypot(db, 'g').channelId).toBeUndefined();

    expect(hallSettings(db, 'g').channelId).toBeUndefined();
    setHallChannel(db, 'g', 'hall', 8);
    setHallThreshold(db, 'g', 9, 9);
    expect(hallSettings(db, 'g')).toEqual({ channelId: 'hall', threshold: 9 });
    expect(clearHallChannelEverywhere(db, 'hall', 10)).toEqual(['g']);
    expect(hallSettings(db, 'g').channelId).toBeUndefined();
  });

  it('sees a write by a store that knows nothing about it, and by raw SQL', () => {
    setStoredPrefix(db, 'g', '!', 1);
    expect(storedPrefix(db, 'g')).toBe('!');
    // Another column of the same row: the copy is of the whole row.
    setLogChannel(db, 'g', 'mod', 'log', 2);
    expect(cachedGuildSettings(db, 'g')?.modLogChannelId).toBe('log');
    db.update(guildSettings)
      .set({ commandPrefix: '$' })
      .where(eq(guildSettings.guildId, 'g'))
      .run();
    expect(storedPrefix(db, 'g')).toBe('$');
    db.$client.prepare("UPDATE guild_settings SET command_prefix = '%' WHERE guild_id = 'g'").run();
    expect(storedPrefix(db, 'g')).toBe('%');
    db.$client.exec("INSERT OR REPLACE INTO guild_settings (guild_id, updated_at) VALUES ('g', 3)");
    expect(storedPrefix(db, 'g')).toBeUndefined();
    db.$client.exec("UPDATE guild_settings SET guild_id = 'h', command_prefix = '+'");
    expect(storedPrefix(db, 'g')).toBeUndefined();
    expect(storedPrefix(db, 'h')).toBe('+');
    db.$client.exec('DELETE FROM guild_settings');
    expect(storedPrefix(db, 'h')).toBeUndefined();
  });

  it('forgets a purged server and keeps the others', () => {
    setStoredPrefix(db, 'gone', '!', 1);
    setStoredPrefix(db, 'stays', '$', 1);
    setHallChannel(db, 'gone', 'hall', 1);
    expect(storedPrefix(db, 'gone')).toBe('!');
    expect(storedPrefix(db, 'stays')).toBe('$');
    purgeGuild(db, 'gone');
    expect(storedPrefix(db, 'gone')).toBeUndefined();
    expect(hallSettings(db, 'gone').channelId).toBeUndefined();
    expect(reads(() => expect(storedPrefix(db, 'stays')).toBe('$'))).toBe(0);
  });

  it('keeps two databases apart', () => {
    const other = testDatabase();
    setStoredPrefix(db, 'g', '!', 1);
    expect(storedPrefix(db, 'g')).toBe('!');
    expect(storedPrefix(other, 'g')).toBeUndefined();
    setStoredPrefix(other, 'g', '$', 1);
    expect(storedPrefix(other, 'g')).toBe('$');
    expect(storedPrefix(db, 'g')).toBe('!');
  });

  it('shows the old value again after a transaction rolls back', () => {
    setStoredPrefix(db, 'g', '!', 1);
    expect(storedPrefix(db, 'g')).toBe('!');
    expect(() =>
      db.transaction((tx) => {
        setStoredPrefix(tx, 'g', '$', 2);
        // Inside the transaction both handles see its own write, and neither read is kept.
        expect(storedPrefix(tx, 'g')).toBe('$');
        expect(storedPrefix(db, 'g')).toBe('$');
        throw new Error('roll back');
      }),
    ).toThrow('roll back');
    expect(storedPrefix(db, 'g')).toBe('!');
    // The value read in the rolled-back transaction must not come back with a later write.
    setLogChannel(db, 'g', 'mod', 'log', 3);
    expect(storedPrefix(db, 'g')).toBe('!');
  });

  it('shows a committed transaction and a rolled-back savepoint inside it', () => {
    setStoredPrefix(db, 'g', '!', 1);
    expect(storedPrefix(db, 'g')).toBe('!');
    db.transaction((tx) => {
      setStoredPrefix(tx, 'g', '$', 2);
      try {
        tx.transaction((inner) => {
          setStoredPrefix(inner, 'g', '%', 3);
          throw new Error('inner');
        });
      } catch {
        // the savepoint is rolled back, the outer write stays
      }
    });
    expect(storedPrefix(db, 'g')).toBe('$');
  });

  it('installs nothing when first read inside a transaction', () => {
    db.transaction((tx) => {
      expect(storedPrefix(db, 'g')).toBeUndefined();
      setStoredPrefix(tx, 'g', '!', 1);
      expect(storedPrefix(db, 'g')).toBe('!');
    });
    expect(storedPrefix(db, 'g')).toBe('!');
    setStoredPrefix(db, 'g', '$', 2);
    expect(storedPrefix(db, 'g')).toBe('$');
  });

  it('throws on a closed database instead of answering from memory', () => {
    setStoredPrefix(db, 'g', '!', 1);
    expect(storedPrefix(db, 'g')).toBe('!');
    db.$client.close();
    expect(() => storedPrefix(db, 'g')).toThrow();
  });

  it('stays bounded', () => {
    for (let index = 0; index <= settingsCacheLimit; index += 1) {
      cachedGuildSettings(db, `g${index}`);
    }
    // Reaching the limit dropped every copy but the newest, so the first server is read again.
    expect(reads(() => cachedGuildSettings(db, `g${settingsCacheLimit}`))).toBe(0);
    expect(reads(() => cachedGuildSettings(db, 'g0'))).toBe(1);
    setStoredPrefix(db, 'g0', '!', 1);
    expect(storedPrefix(db, 'g0')).toBe('!');
  });
});
