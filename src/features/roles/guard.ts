import { alwaysRoles } from './config.js';

export interface RestoreGuard {
  /** Counts a restore: 'tripped' is the first refusal in a window, 'blocked' every later one. */
  take(key: string, now: number): 'ok' | 'tripped' | 'blocked';
  /** Gives back the 'ok' take made at `now`, for a restore that failed. */
  refund(key: string, now: number): void;
  /** Whether a restore has been refused and the window is still full. Counts nothing. */
  blocked(key: string, now: number): boolean;
}

export function createRestoreGuard(
  limit: number = alwaysRoles.restoreLimit,
  windowMs: number = alwaysRoles.restoreWindowMs,
): RestoreGuard {
  const entries = new Map<string, { taken: number[]; tripped: boolean }>();

  function prune(now: number) {
    for (const [key, entry] of entries) {
      entry.taken = entry.taken.filter((at) => now - at < windowMs);
      if (entry.taken.length < limit) entry.tripped = false;
      if (entry.taken.length === 0) entries.delete(key);
    }
  }

  return {
    take(key, now) {
      prune(now);
      const entry = entries.get(key) ?? { taken: [], tripped: false };
      entries.set(key, entry);
      if (entry.taken.length < limit) {
        entry.taken.push(now);
        return 'ok';
      }
      if (entry.tripped) return 'blocked';
      entry.tripped = true;
      return 'tripped';
    },
    refund(key, now) {
      const taken = entries.get(key)?.taken;
      const index = taken?.lastIndexOf(now) ?? -1;
      if (index >= 0) taken?.splice(index, 1);
    },
    blocked(key, now) {
      prune(now);
      return entries.get(key)?.tripped ?? false;
    },
  };
}
