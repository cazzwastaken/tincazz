import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { watchRowChanges } from '../src/db/row-changes.js';
import { wallets } from '../src/db/schema.js';
import { testDatabase } from './support/db.js';

let db: Db;
let seen: string[];

const wallet =
  "INSERT INTO wallets (guild_id, user_id, balance, created_at) VALUES ('g', 'u', 1, 1)";

beforeEach(() => {
  db = testDatabase();
  seen = [];
});

function watch(options: { updateOf?: boolean; inserts?: boolean } = {}) {
  watchRowChanges(
    db,
    {
      name: 'test_wallets',
      table: wallets,
      keys: [wallets.guildId, wallets.userId],
      updateOf: options.updateOf ? [wallets.lastChatRewardAt] : undefined,
      inserts: options.inserts,
    },
    (...keys) => seen.push(keys.join(':')),
  );
}

describe('watchRowChanges', () => {
  it('reports inserts, updates and deletes with the key columns', () => {
    watch();
    db.$client.exec(wallet);
    db.$client.exec('UPDATE wallets SET balance = 2');
    db.$client.exec('DELETE FROM wallets');
    expect(seen).toEqual(['g:u', 'g:u', 'g:u']);
  });

  it('reports only updates of the named columns, and no inserts when asked', () => {
    watch({ updateOf: true, inserts: false });
    db.$client.exec(wallet);
    db.$client.exec('UPDATE wallets SET balance = 2');
    expect(seen).toEqual([]);
    db.$client.exec('UPDATE wallets SET last_chat_reward_at = 5');
    expect(seen).toEqual(['g:u']);
  });

  it('reports the old key of a row whose key changed', () => {
    watch({ updateOf: true, inserts: false });
    db.$client.exec(wallet);
    db.$client.exec("UPDATE wallets SET user_id = 'v'");
    expect(seen).toEqual(['g:u']);
  });

  it('reports a write that is rolled back', () => {
    watch();
    expect(() =>
      db.transaction(() => {
        db.$client.exec(wallet);
        throw new Error('roll back');
      }),
    ).toThrow('roll back');
    expect(seen).toEqual(['g:u']);
  });

  it('keeps an earlier watch of the same name working', () => {
    const first: string[] = [];
    watchRowChanges(
      db,
      { name: 'test_wallets', table: wallets, keys: [wallets.userId] },
      (userId) => first.push(userId as string),
    );
    watch();
    watch();
    db.$client.exec(wallet);
    expect(first).toEqual(['u']);
    expect(seen).toEqual(['g:u', 'g:u']);
  });

  it('refuses to install inside a transaction', () => {
    db.transaction(() => {
      expect(() => watch()).toThrow('inside a transaction');
    });
  });

  it('watches one connection only', () => {
    watch();
    testDatabase().$client.exec(wallet);
    expect(seen).toEqual([]);
  });
});
