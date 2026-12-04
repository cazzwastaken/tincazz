import { container } from '@sapphire/framework';
import type { ModEvent } from '../logs/events.js';
import { logMod } from '../logs/send.js';

export type ModerationNotice = Extract<ModEvent, { type: 'moderation_notice' }>;

const windowMs = 30_000;
const maxTotal = 120;
const maxInFlight = 16;

interface SignalBudget {
  window: number;
  total: number;
  active: number;
  guilds: Map<string, number>;
}

declare module '@sapphire/pieces' {
  interface Container {
    moderationSignalBudget?: SignalBudget;
    moderationAuditBudget?: SignalBudget;
  }
}

// Audit entries are rarer and matter more than message signals, so they get their own allowance.
const buckets = {
  message: { key: 'moderationSignalBudget', maxPerGuild: 10 },
  audit: { key: 'moderationAuditBudget', maxPerGuild: 30 },
} as const;

/** Drop excess events; never queue text or delay a checked audience. */
export async function logNoisyModEvent(
  guildId: string,
  build: () => ModerationNotice,
  { bucket = 'message' as keyof typeof buckets, at = Date.now() } = {},
): Promise<void> {
  const now = Date.now();
  const { key, maxPerGuild } = buckets[bucket];
  const window = Math.floor(now / windowMs);
  container[key] ??= { window, total: 0, active: 0, guilds: new Map() };
  const budget = container[key];
  if (budget.active >= maxInFlight) return;
  if (budget.window !== window) {
    budget.window = window;
    budget.total = 0;
    budget.guilds.clear();
  }
  if (budget.total >= maxTotal) return;
  const sent = budget.guilds.get(guildId) ?? 0;
  if (sent >= maxPerGuild) return;
  budget.guilds.set(guildId, sent + 1);
  budget.total++;
  budget.active++;
  try {
    await logMod(guildId, build(), at);
  } finally {
    budget.active--;
  }
}
