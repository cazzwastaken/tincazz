const ttlMs = 60_000;
const expiries = new Map<string, number>();

/** Call before the bot deletes a user's message, so message logs don't report or quote it. */
export function markOwnDelete(channelId: string, messageId: string, now = Date.now()): void {
  // Insertion order is expiry order, so pruning stops at the first live entry.
  for (const [key, expiry] of expiries) {
    if (expiry > now) break;
    expiries.delete(key);
  }
  expiries.set(`${channelId}:${messageId}`, now + ttlMs);
}

export function isOwnDelete(channelId: string, messageId: string, now = Date.now()): boolean {
  return (expiries.get(`${channelId}:${messageId}`) ?? 0) > now;
}
