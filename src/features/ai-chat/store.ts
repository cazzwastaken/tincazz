import { and, asc, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { guildAiChatChannels, guildSettings } from '../../db/schema.js';
import { aiChat } from './config.js';

export function aiChatEnabled(db: DbOrTx, guildId: string): boolean {
  const row = db
    .select({ enabled: guildSettings.aiChatEnabled })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.enabled ?? false;
}

/** Turns AI chat on or off for a server and returns the previous state. */
export function setAiChatEnabled(
  db: DbOrTx,
  guildId: string,
  enabled: boolean,
  now: number,
): boolean {
  const previous = aiChatEnabled(db, guildId);
  if (previous === enabled) return previous;
  db.insert(guildSettings)
    .values({ guildId, aiChatEnabled: enabled, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { aiChatEnabled: enabled, updatedAt: now },
    })
    .run();
  return previous;
}

/** The channels AI chat is limited to, oldest first. Empty means every channel. */
export function aiChatChannels(db: DbOrTx, guildId: string): string[] {
  return db
    .select({ channelId: guildAiChatChannels.channelId })
    .from(guildAiChatChannels)
    .where(eq(guildAiChatChannels.guildId, guildId))
    .orderBy(asc(guildAiChatChannels.createdAt), asc(guildAiChatChannels.channelId))
    .all()
    .map((row) => row.channelId);
}

export function addAiChatChannel(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  now: number,
): 'added' | 'exists' | 'full' {
  return db.transaction((tx) => {
    const current = aiChatChannels(tx, guildId);
    if (current.includes(channelId)) return 'exists';
    if (current.length >= aiChat.maxChannels) return 'full';
    tx.insert(guildAiChatChannels).values({ guildId, channelId, createdAt: now }).run();
    return 'added';
  });
}

export function removeAiChatChannel(db: DbOrTx, guildId: string, channelId: string): boolean {
  const result = db
    .delete(guildAiChatChannels)
    .where(
      and(eq(guildAiChatChannels.guildId, guildId), eq(guildAiChatChannels.channelId, channelId)),
    )
    .run();
  return result.changes > 0;
}

/** Removes a deleted channel everywhere and returns the servers it was listed in. */
export function removeAiChatChannelEverywhere(db: DbOrTx, channelId: string): string[] {
  return db
    .delete(guildAiChatChannels)
    .where(eq(guildAiChatChannels.channelId, channelId))
    .returning({ guildId: guildAiChatChannels.guildId })
    .all()
    .map(({ guildId }) => guildId);
}

interface MaybeThread {
  isThread(): boolean;
  parentId?: string | null;
}

/** Whether AI chat may answer in a channel: on for the server and allowed there. A thread counts as its parent. */
export function aiChatAllowed(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  channel?: MaybeThread | null,
): boolean {
  if (!aiChatEnabled(db, guildId)) return false;
  const listed = aiChatChannels(db, guildId);
  if (listed.length === 0) return true;
  const id = channel?.isThread() && channel.parentId ? channel.parentId : channelId;
  return listed.includes(id);
}
