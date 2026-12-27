import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db/index.js';
import { wallets } from '../src/db/schema.js';
import { findWallet, isChatRewardable, rewardChat } from '../src/features/economy/index.js';
import { purgeGuild } from '../src/features/guilds/index.js';
import { testDatabase } from './support/db.js';
import { expectLedgerConsistent } from './support/ledger.js';

const base = {
  author: { bot: false },
  webhookId: null,
  system: false,
  guildId: '2',
  content: 'hi',
};

describe('isChatRewardable', () => {
  it('accepts a normal message', () => {
    expect(isChatRewardable(base, ['?'])).toBe(true);
  });

  it.each([
    ['bots', { author: { bot: true } }],
    ['webhooks', { webhookId: '5' }],
    ['system messages', { system: true }],
    ['DMs', { guildId: null }],
    ['prefix commands', { content: '?ping' }],
  ])('ignores %s', (_name, override) => {
    expect(isChatRewardable({ ...base, ...override }, ['!', '?'])).toBe(false);
  });
});

describe('rewardChat', () => {
  let db: Db;
  beforeEach(() => {
    db = testDatabase();
  });

  it('pays 5 at most once a minute', () => {
    const t = 1_000_000;
    expect(rewardChat(db, 'g', 'u', t)).toEqual({ amount: 5, balance: 1_005 });
    expect(rewardChat(db, 'g', 'u', t + 59_999)).toBeNull();
    expect(rewardChat(db, 'g', 'u', t + 60_000)).toEqual({ amount: 5, balance: 1_010 });
    expectLedgerConsistent(db);
  });

  it('writes nothing while on cooldown', () => {
    rewardChat(db, 'g', 'u', 1_000_000);
    const before = db.$client.prepare('select count(*) from ledger').pluck().get();
    rewardChat(db, 'g', 'u', 1_000_001);
    expect(db.$client.prepare('select count(*) from ledger').pluck().get()).toBe(before);
  });

  it('asks the database nothing while it remembers the cooldown', () => {
    const t = 1_000_000;
    rewardChat(db, 'g', 'u', t);
    const transaction = vi.spyOn(db, 'transaction');
    expect(rewardChat(db, 'g', 'u', t + 1)).toBeNull();
    expect(rewardChat(db, 'g', 'u', t + 59_999)).toBeNull();
    expect(transaction).not.toHaveBeenCalled();
    // Someone else, and the same member in another server, are not held back by it.
    expect(rewardChat(db, 'g', 'v', t + 1)).not.toBeNull();
    expect(rewardChat(db, 'h', 'u', t + 1)).not.toBeNull();
    expect(rewardChat(db, 'g', 'u', t + 60_000)).toEqual({ amount: 5, balance: 1_010 });
    expectLedgerConsistent(db);
  });

  it('learns a cooldown it did not start from the wallet', () => {
    const t = 1_000_000;
    rewardChat(db, 'g', 'u', t);
    // What a restart leaves: the wallet has the time, the process remembers nothing.
    const restarted = testDatabase();
    restarted.$client.exec(
      `INSERT INTO wallets (guild_id, user_id, balance, created_at, last_chat_reward_at) VALUES ('g', 'u', 1005, 1, ${t})`,
    );
    const transaction = vi.spyOn(restarted, 'transaction');
    expect(rewardChat(restarted, 'g', 'u', t + 10)).toBeNull();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(rewardChat(restarted, 'g', 'u', t + 20)).toBeNull();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(rewardChat(restarted, 'g', 'u', t + 60_000)?.balance).toBe(1_010);
  });

  it('pays a wallet that was deleted or reset inside the cooldown', () => {
    const t = 1_000_000;
    rewardChat(db, 'g', 'u', t);
    purgeGuild(db, 'g');
    expect(rewardChat(db, 'g', 'u', t + 1)).toEqual({ amount: 5, balance: 1_005 });
    db.update(wallets).set({ lastChatRewardAt: null }).run();
    expect(rewardChat(db, 'g', 'u', t + 2)).toEqual({ amount: 5, balance: 1_010 });
    db.update(wallets)
      .set({ lastChatRewardAt: t - 60_000 })
      .run();
    expect(rewardChat(db, 'g', 'u', t + 3)).toEqual({ amount: 5, balance: 1_015 });
  });

  it('remembers nothing from a transaction that rolls back', () => {
    const t = 1_000_000;
    expect(() =>
      db.transaction(() => {
        expect(rewardChat(db, 'g', 'u', t)).not.toBeNull();
        expect(rewardChat(db, 'g', 'u', t + 1)).toBeNull();
        throw new Error('roll back');
      }),
    ).toThrow('roll back');
    expect(findWallet(db, 'g', 'u')).toBeUndefined();
    expect(rewardChat(db, 'g', 'u', t + 2)).toEqual({ amount: 5, balance: 1_005 });
  });

  it('keeps two databases apart', () => {
    const other = testDatabase();
    rewardChat(db, 'g', 'u', 1_000_000);
    expect(rewardChat(other, 'g', 'u', 1_000_001)).toEqual({ amount: 5, balance: 1_005 });
  });
});
