import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { watchRowChanges } from '../../db/row-changes.js';
import { wallets } from '../../db/schema.js';
import { chatReward } from './config.js';
import { credit } from './ledger.js';
import { getOrCreateWallet } from './wallets.js';

export interface ChatMessageLike {
  author: { bot: boolean };
  webhookId: string | null;
  system: boolean;
  guildId: string | null;
  content: string;
}

/** Real members chatting in a guild; bots, webhooks, system messages, DMs and commands earn nothing. */
export function isChatRewardable(message: ChatMessageLike, prefixes: readonly string[]): boolean {
  if (message.author.bot || message.webhookId !== null || message.system) {
    return false;
  }
  if (message.guildId === null) {
    return false;
  }
  return !prefixes.some((prefix) => prefix !== '' && message.content.startsWith(prefix));
}

/** Above this many members the remembered cooldowns are dropped and read again as needed. */
export const chatCooldownLimit = 50_000;

/**
 * When each member was last paid, per database object, so a message inside the cooldown costs no
 * query. Only a copy of committed `wallets.last_chat_reward_at` values: the table decides whenever
 * a member is not in it (after a restart, say), and `watchRowChanges` drops a member's entry when
 * anything deletes the wallet or writes that column.
 */
const cooldowns = new WeakMap<Db, Map<string, number>>();

const cooldownKey = (guildId: string, userId: string) => `${guildId}:${userId}`;

function cooldownsOf(db: Db): Map<string, number> | undefined {
  // Inside a transaction nothing is remembered: it may still roll back.
  if (db.$client.inTransaction) return undefined;
  const existing = cooldowns.get(db);
  if (existing) return existing;
  const paidAt = new Map<string, number>();
  watchRowChanges(
    db,
    {
      name: 'chat_cooldown',
      table: wallets,
      keys: [wallets.guildId, wallets.userId],
      updateOf: [wallets.lastChatRewardAt],
      inserts: false,
    },
    (guildId, userId) => paidAt.delete(cooldownKey(guildId as string, userId as string)),
  );
  cooldowns.set(db, paidAt);
  return paidAt;
}

/** Pays the chat reward, or returns null (writing nothing) while the cooldown is running. */
export function rewardChat(
  db: Db,
  guildId: string,
  userId: string,
  now: number,
): { amount: number; balance: number } | null {
  const paidAt = cooldownsOf(db);
  const key = cooldownKey(guildId, userId);
  const remembered = paidAt?.get(key);
  if (remembered !== undefined && now < remembered + chatReward.cooldownMs) {
    return null;
  }
  let lastPaidAt: number | null = null;
  const paid = db.transaction((tx) => {
    const wallet = getOrCreateWallet(tx, guildId, userId, now);
    if (wallet.lastChatRewardAt !== null && now < wallet.lastChatRewardAt + chatReward.cooldownMs) {
      lastPaidAt = wallet.lastChatRewardAt;
      return null;
    }
    const balance = credit(tx, { guildId, userId, amount: chatReward.amount, reason: 'chat', now });
    tx.update(wallets)
      .set({ lastChatRewardAt: now })
      .where(and(eq(wallets.guildId, guildId), eq(wallets.userId, userId)))
      .run();
    lastPaidAt = now;
    return { amount: chatReward.amount, balance };
  });
  // After the commit, since the write above dropped the entry.
  if (paidAt && lastPaidAt !== null) {
    if (paidAt.size >= chatCooldownLimit) paidAt.clear();
    paidAt.set(key, lastPaidAt);
  }
  return paid;
}
