import { container } from '@sapphire/framework';
import { honeypotConfig } from './config.js';

export type GuardOutcome = 'softbanned' | 'failed';

export type GuardEntry =
  { state: 'in-flight' } | { state: 'done'; outcome: GuardOutcome; until: number };

export type GuardResult = { begun: true } | { begun: false; blockedBy: 'in-flight' | GuardOutcome };

declare module '@sapphire/pieces' {
  interface Container {
    /** Honeypot handling per `guild:user`, in flight or cooling down. Lost on restart. */
    honeypotGuard?: Map<string, GuardEntry>;
    /** When each exempt `guild:user` may get the explanation DM again. Lost on restart. */
    honeypotNotified?: Map<string, number>;
  }
}

// Held on the container so every loaded copy of this module (pieces included) shares one state.
const guard = (): Map<string, GuardEntry> => {
  container.honeypotGuard ??= new Map();
  return container.honeypotGuard;
};

export function guardKey(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

/**
 * Claims the account for one softban attempt. Blocks while an attempt is in flight and for
 * `cooldownMs` after it finishes, so a burst of messages yields one softban.
 */
export function tryBegin(key: string, now: number): GuardResult {
  const entries = guard();
  for (const [k, entry] of entries) {
    // In-flight entries are never pruned: the caller always calls `finish`.
    if (entry.state === 'done' && now >= entry.until) {
      entries.delete(k);
    }
  }
  const entry = entries.get(key);
  if (entry) {
    return { begun: false, blockedBy: entry.state === 'in-flight' ? 'in-flight' : entry.outcome };
  }
  entries.set(key, { state: 'in-flight' });
  return { begun: true };
}

/** Ends the attempt and starts the cooldown from `now`. */
export function finish(key: string, now: number, outcome: GuardOutcome): void {
  guard().set(key, { state: 'done', outcome, until: now + honeypotConfig.cooldownMs });
}

/** Whether a softban of this account is running, or worked at or after `since`. */
export function softbannedAround(guildId: string, userId: string, since: number): boolean {
  const entry = guard().get(guardKey(guildId, userId));
  if (!entry) return false;
  if (entry.state === 'in-flight') return true;
  return entry.outcome === 'softbanned' && entry.until - honeypotConfig.cooldownMs >= since;
}

const notified = (): Map<string, number> => {
  container.honeypotNotified ??= new Map();
  return container.honeypotNotified;
};

/**
 * Whether an exempt member (staff, the owner) gets the explanation DM now: once per
 * `notifyCooldownMs`, so someone testing or spamming the honeypot gets one DM, not one per message.
 */
export function tryNotify(key: string, now: number): boolean {
  const entries = notified();
  for (const [k, until] of entries) {
    if (now >= until) entries.delete(k);
  }
  if (entries.has(key)) return false;
  entries.set(key, now + honeypotConfig.notifyCooldownMs);
  return true;
}

export function resetGuard(): void {
  guard().clear();
  notified().clear();
}
