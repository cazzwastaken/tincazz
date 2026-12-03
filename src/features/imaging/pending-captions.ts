import { container } from '@sapphire/framework';
import type { MessageSnapshot } from './message.js';

interface PendingCaption {
  snapshot: MessageSnapshot;
  expiresAt: number;
}

declare module '@sapphire/pieces' {
  interface Container {
    /**
     * Messages picked with the "Caption message" menu where the bot cannot fetch them (DMs,
     * servers without the bot and channels it cannot see), by `userId:messageId`, oldest first. Lost on restart.
     */
    pendingCaptions?: Map<string, PendingCaption>;
  }
}

/** How long a picked message waits for its caption modal. */
export const pendingCaptionTtlMs = 15 * 60_000;
/** At most this many picked messages are held per user; their oldest is dropped first. */
const pendingCaptionUserLimit = 5;
/** At most this many picked messages are held; the oldest is dropped first. */
export const pendingCaptionLimit = 500;

// Held on the container so every loaded copy of this module (pieces included) shares one state.
const pending = (): Map<string, PendingCaption> => {
  container.pendingCaptions ??= new Map();
  return container.pendingCaptions;
};

const key = (userId: string, messageId: string) => `${userId}:${messageId}`;

/**
 * Keeps the snapshot of a message a user picked with the "Caption message" menu until their modal
 * comes back. Where the bot cannot fetch the message again, the menu's interaction still
 * carries it as Discord showed it to that user, so only that user's modal can take it.
 */
export function stashCaptionTarget(
  userId: string,
  messageId: string,
  snapshot: MessageSnapshot,
  now = Date.now(),
): void {
  const entries = pending();
  const id = key(userId, messageId);
  // Re-inserted at the end, so the map stays ordered oldest first.
  entries.delete(id);
  entries.set(id, { snapshot, expiresAt: now + pendingCaptionTtlMs });
  const own = [...entries.keys()].filter((other) => other.startsWith(`${userId}:`));
  for (const oldId of own.slice(0, -pendingCaptionUserLimit)) entries.delete(oldId);
  for (const [oldId, entry] of entries) {
    if (entries.size <= pendingCaptionLimit && entry.expiresAt > now) break;
    entries.delete(oldId);
  }
}

/** The stashed snapshot for this user and message, once: taking it removes it. */
export function takeCaptionTarget(
  userId: string,
  messageId: string,
  now = Date.now(),
): MessageSnapshot | undefined {
  const entries = pending();
  const id = key(userId, messageId);
  const entry = entries.get(id);
  if (!entry) return undefined;
  entries.delete(id);
  return entry.expiresAt > now ? entry.snapshot : undefined;
}
