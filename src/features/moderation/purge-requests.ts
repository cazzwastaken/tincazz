import { container } from '@sapphire/framework';

/** A `/purge` waiting for its moderator to press Confirm. */
export interface PendingPurge {
  guildId: string;
  actorId: string;
  /** Where the command ran; its permissions are checked again at confirm time. */
  originId: string;
  targetId: string;
  count: number;
  /** Only messages newer than this one are checked. */
  untilId?: string;
  authorId?: string;
  /** Messages of the command itself (a prefix line and its prompt) that a purge leaves alone. */
  skipIds?: string[];
  reason: string;
  expiresAt: number;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Purges awaiting confirmation, by command interaction ID, oldest first. Lost on restart. */
    moderationPurges?: Map<string, PendingPurge>;
  }
}

/** How long the Confirm button works. */
export const purgeConfirmTtlMs = 2 * 60_000;
/** At most this many prompts are held; the oldest are dropped first. */
const pendingLimit = 200;

// Held on the container so every loaded copy of this module (pieces included) shares one state.
const pending = (): Map<string, PendingPurge> => {
  container.moderationPurges ??= new Map();
  return container.moderationPurges;
};

export function holdPurge(token: string, request: Omit<PendingPurge, 'expiresAt'>, now: number) {
  const entries = pending();
  const expiresAt = now + purgeConfirmTtlMs;
  entries.set(token, { ...request, expiresAt });
  for (const [id, entry] of entries) {
    if (entries.size <= pendingLimit && entry.expiresAt > now) break;
    entries.delete(id);
  }
  return expiresAt;
}

/** The live request, without taking it. */
export function peekPurge(token: string, now = Date.now()): PendingPurge | undefined {
  const entry = pending().get(token);
  if (entry && entry.expiresAt <= now) {
    pending().delete(token);
    return undefined;
  }
  return entry;
}

/** Leaves one more message (the prompt itself) out of a held purge. */
export function skipPurgeMessage(token: string, messageId: string, now = Date.now()): void {
  peekPurge(token, now)?.skipIds?.push(messageId);
}

/** Takes the request once: a second press finds nothing. */
export function takePurge(token: string, now = Date.now()): PendingPurge | undefined {
  const entry = peekPurge(token, now);
  pending().delete(token);
  return entry;
}
