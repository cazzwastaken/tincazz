import { aiChat } from './config.js';

export type LimitVerdict = 'ok' | 'cooldown' | 'rate';

export interface Limits {
  /** Counts a request when it is allowed; a refused one counts for nothing. */
  check(userId: string, now: number): LimitVerdict;
}

/** A per-user cooldown plus a global requests-per-minute window, both in memory. */
export function createLimits(
  userCooldownMs: number = aiChat.userCooldownMs,
  perMinute: number = aiChat.globalPerMinute,
): Limits {
  const lastByUser = new Map<string, number>();
  let recent: number[] = [];
  return {
    check(userId, now) {
      const last = lastByUser.get(userId);
      if (last !== undefined && now - last < userCooldownMs) return 'cooldown';
      recent = recent.filter((at) => now - at < 60_000);
      if (recent.length >= perMinute) return 'rate';
      recent.push(now);
      lastByUser.set(userId, now);
      if (lastByUser.size > 1_000) {
        for (const [id, at] of lastByUser) if (now - at >= userCooldownMs) lastByUser.delete(id);
      }
      return 'ok';
    },
  };
}
