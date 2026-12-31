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

/** The role whose members get answers in every channel, or undefined when none is set. */
export function aiChatBypassRole(db: DbOrTx, guildId: string): string | undefined {
  const row = db
    .select({ roleId: guildSettings.aiChatBypassRoleId })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.roleId ?? undefined;
}

/** Sets (or, with undefined, clears) the bypass role and returns the previous one. */
export function setAiChatBypassRole(
  db: DbOrTx,
  guildId: string,
  roleId: string | undefined,
  now: number,
): string | undefined {
  return db.transaction((tx) => {
    const previous = aiChatBypassRole(tx, guildId);
    if (previous === roleId) return previous;
    const value = roleId ?? null;
    tx.insert(guildSettings)
      .values({ guildId, aiChatBypassRoleId: value, updatedAt: now })
      .onConflictDoUpdate({
        target: guildSettings.guildId,
        set: { aiChatBypassRoleId: value, updatedAt: now },
      })
      .run();
    return previous;
  });
}

/** Clears the bypass role when it is this (deleted) role; true when it was. */
export function clearAiChatBypassRoleIf(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  now: number,
): boolean {
  const result = db
    .update(guildSettings)
    .set({ aiChatBypassRoleId: null, updatedAt: now })
    .where(and(eq(guildSettings.guildId, guildId), eq(guildSettings.aiChatBypassRoleId, roleId)))
    .run();
  return result.changes > 0;
}

interface MaybeThread {
  isThread(): boolean;
  parentId?: string | null;
}

/**
 * The asker's roles as discord.js offers them: a cached `GuildMember` (`roles.cache`) or the raw
 * interaction member (`roles`, an array of IDs).
 */
export type AskerRoles = { roles?: unknown } | null | undefined;

/** Whether the member has the role. Unknown roles count as not having it: nothing is fetched. */
export function memberHasRole(member: AskerRoles, roleId: string): boolean {
  const roles = member?.roles;
  if (Array.isArray(roles)) return roles.includes(roleId);
  const cache = (roles as { cache?: { has?: unknown } } | null | undefined)?.cache;
  return typeof cache?.has === 'function' ? cache.has(roleId) === true : false;
}

/**
 * Whether AI chat may answer in a channel: on for the server and allowed there. A thread counts as
 * its parent. A member with the bypass role is answered in every channel.
 */
export function aiChatAllowed(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  channel?: MaybeThread | null,
  member?: AskerRoles,
): boolean {
  if (!aiChatEnabled(db, guildId)) return false;
  const listed = aiChatChannels(db, guildId);
  if (listed.length === 0) return true;
  const id = channel?.isThread() && channel.parentId ? channel.parentId : channelId;
  if (listed.includes(id)) return true;
  const bypass = aiChatBypassRole(db, guildId);
  return bypass !== undefined && memberHasRole(member, bypass);
}

/**
 * A server's instructions as stored: line endings normalised, control characters (except tabs
 * and newlines) removed, trimmed and cut to the limit. Empty means no instructions.
 */
export function cleanServerPrompt(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, '\n')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  return Array.from(text).slice(0, aiChat.maxPromptChars).join('').trim();
}

/** The server's own AI chat instructions, or undefined when it has none. */
export function aiChatPrompt(db: DbOrTx, guildId: string): string | undefined {
  const row = db
    .select({ prompt: guildSettings.aiChatPrompt })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.prompt ?? undefined;
}

/** Sets (or, with an empty text, clears) the server's instructions; returns the previous ones. */
export function setAiChatPrompt(
  db: DbOrTx,
  guildId: string,
  raw: string,
  now: number,
): string | undefined {
  const prompt = cleanServerPrompt(raw);
  const value = prompt === '' ? null : prompt;
  return db.transaction((tx) => {
    const previous = aiChatPrompt(tx, guildId);
    tx.insert(guildSettings)
      .values({ guildId, aiChatPrompt: value, updatedAt: now })
      .onConflictDoUpdate({
        target: guildSettings.guildId,
        set: { aiChatPrompt: value, updatedAt: now },
      })
      .run();
    return previous;
  });
}

/** Whether questions about the conversation may read the channel's recent messages (off by default). */
export function aiChatChannelContext(db: DbOrTx, guildId: string): boolean {
  const row = db
    .select({ on: guildSettings.aiChatChannelContext })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.on ?? false;
}

/** Turns channel context on or off for a server and returns the previous state. */
export function setAiChatChannelContext(
  db: DbOrTx,
  guildId: string,
  enabled: boolean,
  now: number,
): boolean {
  const previous = aiChatChannelContext(db, guildId);
  if (previous === enabled) return previous;
  db.insert(guildSettings)
    .values({ guildId, aiChatChannelContext: enabled, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { aiChatChannelContext: enabled, updatedAt: now },
    })
    .run();
  return previous;
}

/** Whether the model may look up the server's members, roles, channels and coin stats (off by default). */
export function aiChatServerInfo(db: DbOrTx, guildId: string): boolean {
  const row = db
    .select({ on: guildSettings.aiChatServerInfo })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.on ?? false;
}

/** Turns server lookups on or off for a server and returns the previous state. */
export function setAiChatServerInfo(
  db: DbOrTx,
  guildId: string,
  enabled: boolean,
  now: number,
): boolean {
  const previous = aiChatServerInfo(db, guildId);
  if (previous === enabled) return previous;
  db.insert(guildSettings)
    .values({ guildId, aiChatServerInfo: enabled, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { aiChatServerInfo: enabled, updatedAt: now },
    })
    .run();
  return previous;
}
