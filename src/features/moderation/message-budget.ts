import { container } from '@sapphire/framework';
import type { ModEvent } from '../logs/events.js';
import { logMod } from '../logs/send.js';

export const noisyLogLimits = {
  windowMs: 30_000,
  /** Cards per bucket per window across every server. */
  maxTotal: 120,
  /** Sends per server per bucket still waiting on Discord; one server can't hold up the others. */
  maxInFlightPerGuild: 4,
};

// Audit entries and AutoMod actions are rarer and matter more than message signals, so each kind
// has its own allowance: a burst of one never uses up another.
const buckets = {
  message: { maxPerGuild: 10 },
  audit: { maxPerGuild: 30 },
  automod: { maxPerGuild: 20 },
} as const;

export type NoisyLogBucket = keyof typeof buckets;

interface SignalBudget {
  window: number;
  total: number;
  /** Cards accepted per server in this window. */
  sent: Map<string, number>;
  /** Sends per server still in flight; entries are removed at zero. */
  active: Map<string, number>;
}

declare module '@sapphire/pieces' {
  interface Container {
    moderationLogBudgets?: Partial<Record<NoisyLogBucket, SignalBudget>>;
  }
}

/** Drop excess events; never queue text or delay a checked audience. Resolves whether it was sent. */
export async function logNoisyModEvent(
  guildId: string,
  build: () => ModEvent | Promise<ModEvent>,
  {
    bucket = 'message' as NoisyLogBucket,
    at = Date.now(),
    onAccepted,
  }: { bucket?: NoisyLogBucket; at?: number; onAccepted?: () => void } = {},
): Promise<boolean> {
  const now = Date.now();
  const window = Math.floor(now / noisyLogLimits.windowMs);
  container.moderationLogBudgets ??= {};
  const budgets = container.moderationLogBudgets;
  budgets[bucket] ??= { window, total: 0, sent: new Map(), active: new Map() };
  const budget = budgets[bucket];
  const active = budget.active.get(guildId) ?? 0;
  if (active >= noisyLogLimits.maxInFlightPerGuild) return false;
  if (budget.window !== window) {
    budget.window = window;
    budget.total = 0;
    budget.sent.clear();
  }
  if (budget.total >= noisyLogLimits.maxTotal) return false;
  const sent = budget.sent.get(guildId) ?? 0;
  if (sent >= buckets[bucket].maxPerGuild) return false;
  budget.sent.set(guildId, sent + 1);
  budget.total++;
  budget.active.set(guildId, active + 1);
  onAccepted?.();
  try {
    // A plain event is sent at once; only an event still being collected (AutoMod) is awaited.
    const event = build();
    await (event instanceof Promise
      ? event.then((ready) => logMod(guildId, ready, at))
      : logMod(guildId, event, at));
  } finally {
    const left = (budget.active.get(guildId) ?? 1) - 1;
    if (left > 0) budget.active.set(guildId, left);
    else budget.active.delete(guildId);
  }
  return true;
}
