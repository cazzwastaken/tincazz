import { container } from '@sapphire/framework';
import type { ModEvent } from '../logs/events.js';
import { modLogCard } from '../logs/mod-cards.js';
import { logMod, sendLog } from '../logs/send.js';
import type { SignalRoute } from './message-audience.js';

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
    /** Per server, the last admitted card still waiting its turn to be sent. */
    moderationLogQueues?: Map<string, Promise<boolean>>;
  }
}

/** Counts a card against its bucket's window, or says the window is full. Holds no send slot. */
function admit(guildId: string, bucket: NoisyLogBucket, now: number): boolean {
  const window = Math.floor(now / noisyLogLimits.windowMs);
  container.moderationLogBudgets ??= {};
  const budgets = container.moderationLogBudgets;
  budgets[bucket] ??= { window, total: 0, sent: new Map(), active: new Map() };
  const budget = budgets[bucket];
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
  return true;
}

/**
 * Drop excess events; never queue text or delay a checked audience. Resolves whether admitted.
 *
 * `prepare` is slow work the card needs first (an audit log lookup that waits for Discord). It
 * runs once the card is admitted but before it takes a send slot, so waiting on it never makes
 * the server's other cards look like a send backlog and get dropped.
 */
export async function logNoisyModEvent<P = undefined>(
  guildId: string,
  build: (prepared: P) => ModEvent | Promise<ModEvent>,
  {
    bucket = 'message' as NoisyLogBucket,
    at = Date.now(),
    route,
    prepare,
  }: {
    bucket?: NoisyLogBucket;
    at?: number;
    route?: SignalRoute;
    prepare?: () => Promise<P>;
  } = {},
): Promise<boolean> {
  container.moderationLogBudgets ??= {};
  const active = container.moderationLogBudgets[bucket]?.active.get(guildId) ?? 0;
  if (active >= noisyLogLimits.maxInFlightPerGuild) return false;
  if (!admit(guildId, bucket, Date.now())) return false;
  const budget = container.moderationLogBudgets[bucket] as SignalBudget;
  const prepared = prepare ? await prepare() : (undefined as P);
  budget.active.set(guildId, (budget.active.get(guildId) ?? 0) + 1);
  try {
    const built = build(prepared);
    const event = built instanceof Promise ? await built : built;
    if (route) {
      await sendLog(
        route.channelId,
        modLogCard(event, at),
        route.allowed,
        'files' in event ? event.files : undefined,
      );
    } else await logMod(guildId, event, at);
  } finally {
    const left = (budget.active.get(guildId) ?? 1) - 1;
    if (left > 0) budget.active.set(guildId, left);
    else budget.active.delete(guildId);
  }
  return true;
}

/**
 * Admits a card that is sent later, once it has been collected: it counts against the window now,
 * so a card that would be dropped is known at once, but it holds no send slot while it waits.
 */
export function admitLaterModEvent(guildId: string, bucket: NoisyLogBucket): boolean {
  return admit(guildId, bucket, Date.now());
}

/**
 * Sends an admitted card. The window already limits how many there are, so they are sent one
 * after another per server instead of being dropped. Only for cards without message text.
 *
 * The card takes its place in the queue and its time now; `build` runs in its turn, so a card
 * still being collected or named holds back the cards after it instead of being overtaken.
 * Resolves whether the card was delivered.
 */
export function sendAdmittedModEvent(
  guildId: string,
  build: () => ModEvent | undefined | Promise<ModEvent | undefined>,
  route: SignalRoute,
  at = Date.now(),
) {
  container.moderationLogQueues ??= new Map();
  const queues = container.moderationLogQueues;
  const next = (queues.get(guildId) ?? Promise.resolve())
    .then(async () => {
      const event = await build();
      return event ? sendLog(route.channelId, modLogCard(event, at), route.allowed) : false;
    })
    .catch(() => {
      // One failed card never stops the ones queued after it or suppresses an audit fallback.
      container.logger.warn(`Could not prepare queued mod log event in ${guildId}`);
      return false;
    });
  queues.set(guildId, next);
  return next.finally(() => {
    if (queues.get(guildId) === next) queues.delete(guildId);
  });
}
