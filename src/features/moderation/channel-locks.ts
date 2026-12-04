import { type BaseGuildTextChannel, OverwriteType, PermissionFlagsBits, Routes } from 'discord.js';
import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { moderationChannelLocks } from '../../db/schema.js';

const permissions = [
  ['sendMessages', PermissionFlagsBits.SendMessages, 'Send Messages'],
  ['sendMessagesInThreads', PermissionFlagsBits.SendMessagesInThreads, 'Send Messages in Threads'],
  ['createPublicThreads', PermissionFlagsBits.CreatePublicThreads, 'Create Public Threads'],
  ['createPrivateThreads', PermissionFlagsBits.CreatePrivateThreads, 'Create Private Threads'],
] as const;

type LockState = Pick<typeof moderationChannelLocks.$inferSelect, (typeof permissions)[number][0]>;

export const lockedPermissions: LockState = {
  sendMessages: false,
  sendMessagesInThreads: false,
  createPublicThreads: false,
  createPrivateThreads: false,
};

const mask = permissions.reduce((bits, [, permission]) => bits | permission, 0n);

export function savedChannelLock(db: DbOrTx, channel: BaseGuildTextChannel) {
  return db
    .select()
    .from(moderationChannelLocks)
    .where(
      and(
        eq(moderationChannelLocks.guildId, channel.guildId),
        eq(moderationChannelLocks.channelId, channel.id),
      ),
    )
    .get();
}

export function saveChannelLock(
  db: DbOrTx,
  channel: BaseGuildTextChannel,
  state: LockState,
  createdAt: number,
) {
  db.insert(moderationChannelLocks)
    .values({
      ...state,
      guildId: channel.guildId,
      channelId: channel.id,
      overwriteExisted: channel.permissionOverwrites.cache.has(channel.guildId),
      createdAt,
    })
    .run();
}

export function clearChannelLock(db: DbOrTx, channel: BaseGuildTextChannel, createdAt: number) {
  db.delete(moderationChannelLocks)
    .where(
      and(
        eq(moderationChannelLocks.guildId, channel.guildId),
        eq(moderationChannelLocks.channelId, channel.id),
        eq(moderationChannelLocks.createdAt, createdAt),
      ),
    )
    .run();
}

/** Drops the saved lock of a deleted channel: there is nothing left to restore. */
export function forgetChannelLock(db: DbOrTx, guildId: string, channelId: string) {
  db.delete(moderationChannelLocks)
    .where(
      and(
        eq(moderationChannelLocks.guildId, guildId),
        eq(moderationChannelLocks.channelId, channelId),
      ),
    )
    .run();
}

export function readLockPermissions(channel: BaseGuildTextChannel): LockState {
  const everyone = channel.permissionOverwrites.cache.get(channel.guildId);
  const state = { ...lockedPermissions };
  for (const [key, permission] of permissions) {
    state[key] = everyone?.allow.has(permission, false)
      ? true
      : everyone?.deny.has(permission, false)
        ? false
        : null;
  }
  return state;
}

export function sameLockPermissions(left: LockState, right: LockState): boolean {
  return permissions.every(([key]) => left[key] === right[key]);
}

export function describeLockPermissions(state: LockState): string {
  return permissions
    .map(
      ([key, , label]) =>
        `${label}: ${state[key] === null ? 'Inherit' : state[key] ? 'Allow' : 'Deny'}`,
    )
    .join('; ');
}

/** Discord replaces an overwrite as a unit. Carry forward every bit outside the lock mask. */
export async function writeLockPermissions(
  channel: BaseGuildTextChannel,
  state: LockState,
  preserveEmpty: boolean,
  reason: string,
): Promise<void> {
  const everyone = channel.permissionOverwrites.cache.get(channel.guildId);
  let allow = (everyone?.allow.bitfield ?? 0n) & ~mask;
  let deny = (everyone?.deny.bitfield ?? 0n) & ~mask;
  for (const [key, permission] of permissions) {
    if (state[key] === true) allow |= permission;
    if (state[key] === false) deny |= permission;
  }
  const route = Routes.channelPermission(channel.id, channel.guildId);
  if (allow === 0n && deny === 0n && !preserveEmpty) {
    await channel.client.rest.delete(route, { reason });
  } else {
    await channel.client.rest.put(route, {
      body: { type: OverwriteType.Role, allow: allow.toString(), deny: deny.toString() },
      reason,
    });
  }
}

export function lockBypassNotice(channel: BaseGuildTextChannel): string {
  let roles = 0;
  let members = 0;
  for (const overwrite of channel.permissionOverwrites.cache.values()) {
    if (overwrite.id === channel.guildId || (overwrite.allow.bitfield & mask) === 0n) continue;
    if (overwrite.type === OverwriteType.Role) roles++;
    if (overwrite.type === OverwriteType.Member) members++;
  }
  return `Administrators bypass channel locks. Explicit role or member allows can also bypass this one. Matching allows: ${roles} role, ${members} member.`;
}
