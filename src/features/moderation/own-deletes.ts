import { container } from '@sapphire/framework';

interface OwnDeletes {
  /** `channelId:messageId` to expiry, in expiry order. */
  messages: Map<string, number>;
  /** `guildId:userId` to expiry, in expiry order. */
  banPurges: Map<string, number>;
}

declare module '@sapphire/pieces' {
  interface Container {
    moderationOwnDeletes?: OwnDeletes;
  }
}

// Held on the container so every loaded copy of this module (pieces included) shares one state.
const state = (): OwnDeletes => {
  container.moderationOwnDeletes ??= { messages: new Map(), banPurges: new Map() };
  return container.moderationOwnDeletes;
};

function mark(expiries: Map<string, number>, key: string, expiry: number, now: number): void {
  // Insertion order is expiry order (each map has one TTL), so pruning stops at the first live entry.
  for (const [old, until] of expiries) {
    if (until > now) break;
    expiries.delete(old);
  }
  expiries.delete(key);
  expiries.set(key, expiry);
}

const ttlMs = 60_000;

/** Call before the bot deletes a user's message, so message logs don't report or quote it. */
export function markOwnDelete(channelId: string, messageId: string, now = Date.now()): void {
  mark(state().messages, `${channelId}:${messageId}`, now + ttlMs, now);
}

/** Call when Discord refused the delete, so a real delete of that message is logged again. */
export function forgetOwnDelete(channelId: string, messageId: string): void {
  state().messages.delete(`${channelId}:${messageId}`);
}

export function isOwnDelete(channelId: string, messageId: string, now = Date.now()): boolean {
  return (state().messages.get(`${channelId}:${messageId}`) ?? 0) > now;
}

// Discord deletes a ban's messages in the background, in single and bulk delete events across
// channels, so this marker lasts longer and has its own map (and so its own expiry order).
const banPurgeTtlMs = 5 * 60_000;

/**
 * Call before a ban request from the bot that deletes the user's messages (a `/mod ban` with
 * `delete-hours`, a honeypot softban), so message logs don't report or quote what it removes.
 */
export function markOwnBanPurge(guildId: string, userId: string, now = Date.now()): void {
  mark(state().banPurges, `${guildId}:${userId}`, now + banPurgeTtlMs, now);
}

export function isOwnBanPurge(guildId: string, userId: string, now = Date.now()): boolean {
  return (state().banPurges.get(`${guildId}:${userId}`) ?? 0) > now;
}

/** Call when Discord refused the ban: nothing will be wiped, so real deletes must be logged again. */
export function clearOwnBanPurge(guildId: string, userId: string): void {
  state().banPurges.delete(`${guildId}:${userId}`);
}
