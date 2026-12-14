import { aiChat } from './config.js';

export type LimitVerdict = 'ok' | 'cooldown' | 'rate';

export interface Limits {
  /** Counts a request when it is allowed; a refused one counts for nothing. */
  check(userId: string, now: number): LimitVerdict;
  /** Whether a failure alert for this server and kind may be sent now; counts it when it may. */
  alert(guildId: string, kind: string, now: number): boolean;
  /** Whether a held-back user may be shown so now (once per `aiChat.heldNoticeMs`); counts it. */
  held(userId: string, now: number): boolean;
  /**
   * Whether a user may be told AI chat is off here now: once per person per server per
   * `aiChat.disabledNotice.perUserMs`, and once per channel per `perChannelMs`, so a crowd of
   * mentions shows one notice at a time. Counts it when it may.
   */
  disabled(guildId: string, channelId: string, userId: string, now: number): boolean;
}

/** A per-user cooldown plus a global requests-per-minute window, both in memory. */
export function createLimits(
  userCooldownMs: number = aiChat.userCooldownMs,
  perMinute: number = aiChat.globalPerMinute,
): Limits {
  const lastByUser = new Map<string, number>();
  let recent: number[] = [];
  const lastAlert = new Map<string, number>();
  const lastHeld = new Map<string, number>();
  const lastDisabled = new Map<string, number>();
  return {
    disabled(guildId, channelId, userId, now) {
      const { perUserMs, perChannelMs } = aiChat.disabledNotice;
      const userKey = `u:${guildId}:${userId}`;
      const channelKey = `c:${channelId}`;
      const lastUser = lastDisabled.get(userKey);
      if (lastUser !== undefined && now - lastUser < perUserMs) return false;
      const lastChannel = lastDisabled.get(channelKey);
      if (lastChannel !== undefined && now - lastChannel < perChannelMs) return false;
      lastDisabled.set(userKey, now);
      lastDisabled.set(channelKey, now);
      if (lastDisabled.size > 1_000) {
        const window = Math.max(perUserMs, perChannelMs);
        for (const [id, at] of lastDisabled) if (now - at >= window) lastDisabled.delete(id);
      }
      return true;
    },
    held(userId, now) {
      const last = lastHeld.get(userId);
      if (last !== undefined && now - last < aiChat.heldNoticeMs) return false;
      lastHeld.set(userId, now);
      if (lastHeld.size > 1_000) {
        for (const [id, at] of lastHeld) if (now - at >= aiChat.heldNoticeMs) lastHeld.delete(id);
      }
      return true;
    },
    alert(guildId, kind, now) {
      const key = `${guildId}:${kind}`;
      const last = lastAlert.get(key);
      if (last !== undefined && now - last < aiChat.alertCooldownMs) return false;
      lastAlert.set(key, now);
      if (lastAlert.size > 1_000) {
        for (const [id, at] of lastAlert)
          if (now - at >= aiChat.alertCooldownMs) lastAlert.delete(id);
      }
      return true;
    },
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
