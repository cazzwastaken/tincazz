import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type AutoModerationActionExecution,
  AutoModerationActionType,
  type Guild,
  type GuildAuditLogsEntry,
} from 'discord.js';
import type { AuditAction, AutoModActionFacts, ModEvent } from '../logs/index.js';
import { noteRemoval } from './join-log.js';
import { bindSignalRoute } from './message-audience.js';
import { admitLaterModEvent, logNoisyModEvent, sendAdmittedModEvent } from './message-budget.js';

type AuditFacts = Pick<
  GuildAuditLogsEntry,
  'action' | 'changes' | 'createdTimestamp' | 'executorId' | 'id' | 'targetId'
>;
type AuditEvent = Extract<ModEvent, { type: 'audit_action' }>;

function auditTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** The mod log event for a native kick, ban, unban or timeout made outside this bot. */
export function auditLogEvent(entry: AuditFacts, botId: string): AuditEvent | undefined {
  const { createdTimestamp, executorId, targetId } = entry;
  if (!executorId || executorId === botId || !targetId) return;

  let action: AuditAction;
  let until: number | undefined;
  switch (entry.action) {
    case AuditLogEvent.MemberKick:
      action = 'kick';
      break;
    case AuditLogEvent.MemberBanAdd:
      action = 'ban';
      break;
    case AuditLogEvent.MemberBanRemove:
      action = 'unban';
      break;
    case AuditLogEvent.MemberUpdate: {
      const change = entry.changes.find(({ key }) => key === 'communication_disabled_until');
      if (!change) return;
      const before = auditTimestamp(change.old);
      const wasActive = before !== undefined && before > createdTimestamp;
      until = auditTimestamp(change.new);
      if (until !== undefined && until > createdTimestamp && until !== before) {
        action = wasActive ? 'timeout-changed' : 'timeout';
      } else if (
        wasActive &&
        (change.new == null || (until !== undefined && until <= createdTimestamp))
      ) {
        action = 'untimeout';
        until = undefined;
      } else {
        return;
      }
      break;
    }
    default:
      // Message delete audit counts cannot identify who deleted a particular message.
      return;
  }
  return {
    type: 'audit_action',
    action,
    actorId: executorId,
    targetId,
    auditId: entry.id,
    ...(until === undefined ? {} : { until }),
  };
}

const autoModTimeoutMs = 10_000;
/** How far apart the AutoMod timeout's expected end and the audit entry's `until` may be. */
const untilToleranceMs = 5_000;

/** Waits on the global timer, so tests can drive the collect window with fake timers. */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const autoModLimits = {
  /**
   * Discord sends one event per action of a rule (block, alert, timeout). They arrive together, so
   * the first one waits this long for the rest and they share one card.
   */
  collectMs: 1_500,
  /** How long a fetched rule name is reused. */
  ruleNameTtlMs: 10 * 60_000,
  /** Rule names remembered at most, across every server. */
  maxRuleNames: 500,
};

interface PendingTrigger {
  userId: string;
  actions: AutoModActionFacts[];
  /** Present for admitted triggers: whether their queued card was delivered. */
  delivery?: Promise<boolean>;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** `guildId:userId` to a recent AutoMod timeout and its card's delivery result. */
    moderationAutoModTimeouts?: Map<
      string,
      { forgetAt: number; until: number; delivery: Promise<boolean> }
    >;
    /** AutoMod triggers still collecting actions, keyed by server, source, rule, user and message. */
    moderationAutoModTriggers?: Map<string, PendingTrigger>;
    /** `guildId:ruleId` to the rule's name, and when it was fetched. */
    moderationAutoModRuleNames?: Map<string, { name: string; at: number }>;
    /** `guildId:ruleId` to a rule fetch in progress, shared by every trigger that needs it. */
    moderationAutoModRuleFetches?: Map<string, Promise<string | undefined>>;
  }
}

// On the container so every loaded copy of this module shares them.
const autoModTimeouts = () => {
  container.moderationAutoModTimeouts ??= new Map();
  return container.moderationAutoModTimeouts;
};
const pendingTriggers = () => {
  container.moderationAutoModTriggers ??= new Map();
  return container.moderationAutoModTriggers;
};
const ruleNames = () => {
  container.moderationAutoModRuleNames ??= new Map();
  return container.moderationAutoModRuleNames;
};

function markTimeout(guildId: string, trigger: PendingTrigger, action: AutoModActionFacts) {
  const { delivery, userId } = trigger;
  if (!delivery || action.kind !== 'timeout' || !action.seconds) return;
  const now = Date.now();
  const timeouts = autoModTimeouts();
  for (const [key, { forgetAt }] of timeouts) {
    if (forgetAt > now) break;
    timeouts.delete(key);
  }
  const key = `${guildId}:${userId}`;
  timeouts.delete(key);
  timeouts.set(key, {
    forgetAt: now + autoModTimeoutMs,
    until: now + action.seconds * 1000,
    delivery,
  });
}

type TimeoutEntry = Pick<GuildAuditLogsEntry, 'executor' | 'executorId' | 'targetId'>;

/**
 * Finds the delivery result for a matching AutoMod timeout: same member and end time, within the
 * last few seconds. discord.js only knows the executor when the user is cached, so an unknown
 * executor is judged by timing alone; a cached human other than the member is always a moderator.
 */
function matchingAutoModDelivery(guildId: string, entry: TimeoutEntry, until: number | undefined) {
  const { executor, executorId, targetId } = entry;
  if (!targetId || until === undefined) return;
  const remembered = autoModTimeouts().get(`${guildId}:${targetId}`);
  if (!remembered || remembered.forgetAt <= Date.now()) return;
  if (Math.abs(remembered.until - until) > untilToleranceMs) return;
  // A member cannot time themselves out: as the executor, they stand for AutoMod acting on them.
  if (executorId === targetId || !executor || executor.bot || executor.system) {
    return remembered.delivery;
  }
}

export function onModAuditEntry(entry: GuildAuditLogsEntry, guild: Guild) {
  const botId = container.client.user?.id;
  if (!botId) return;
  const event = auditLogEvent(entry, botId);
  if (!event) return;
  if (event.action === 'kick' || event.action === 'ban') noteRemoval(guild.id, event.targetId);
  const options = { bucket: 'audit', at: entry.createdTimestamp } as const;
  // An audit entry that arrives first still gets its own card. If it matches a pending card,
  // wait for delivery so a dropped AutoMod card doesn't erase the native audit signal.
  const delivery =
    event.action === 'timeout' ? matchingAutoModDelivery(guild.id, entry, event.until) : undefined;
  if (delivery) {
    return delivery.then((sent) => {
      if (!sent) return logNoisyModEvent(guild.id, () => event, options);
    });
  }
  return logNoisyModEvent(guild.id, () => event, options);
}

function actionFacts(execution: AutoModerationActionExecution): AutoModActionFacts | undefined {
  switch (execution.action.type) {
    case AutoModerationActionType.BlockMessage:
      return { kind: 'block-message' };
    case AutoModerationActionType.SendAlertMessage:
      return { kind: 'alert' };
    case AutoModerationActionType.Timeout:
      return { kind: 'timeout', seconds: execution.action.metadata.durationSeconds ?? null };
    case AutoModerationActionType.BlockMemberInteraction:
      return { kind: 'block-interaction' };
    default:
      return undefined;
  }
}

/** The rule's name from the cache, or one fetch (the bot has Manage Server to get these events). */
function ruleName(execution: AutoModerationActionExecution): Promise<string | undefined> {
  const { guild, ruleId } = execution;
  const cached = execution.autoModerationRule?.name;
  if (cached) return Promise.resolve(cached);
  const names = ruleNames();
  const key = `${guild.id}:${ruleId}`;
  const known = names.get(key);
  const now = Date.now();
  if (known && now - known.at < autoModLimits.ruleNameTtlMs) return Promise.resolve(known.name);
  container.moderationAutoModRuleFetches ??= new Map();
  const fetches = container.moderationAutoModRuleFetches;
  const running = fetches.get(key);
  if (running) return running;
  const fetching = Promise.resolve()
    .then(() => guild.autoModerationRules.fetch({ autoModerationRule: ruleId, cache: false }))
    .then(
      (rule) => {
        if (names.size >= autoModLimits.maxRuleNames) names.clear();
        names.set(key, { name: rule.name, at: now });
        return rule.name;
      },
      () => undefined,
    )
    .finally(() => fetches.delete(key));
  fetches.set(key, fetching);
  return fetching;
}

/**
 * One card per AutoMod trigger: the actions of one rule match share it. The card is admitted by the
 * budget and takes its place in the server's queue at once, with the trigger's time (so its timeout
 * can stand in for the audit card, and cards keep trigger order). It is then collected and named in
 * its turn without holding a send slot, so a burst of triggers is not dropped while they wait.
 */
export async function onModAutoModExecution(
  execution: AutoModerationActionExecution,
): Promise<boolean | undefined> {
  const { channelId, guild, messageId, ruleId, userId } = execution;
  const action = actionFacts(execution);
  // Unknown/private sources are not eligible even for the metadata of a rule match.
  if (!action || !channelId) return;
  const route = bindSignalRoute(container.db, guild, channelId);
  if (!route) return;

  const triggers = pendingTriggers();
  const key = `${guild.id}:${channelId}:${ruleId}:${userId}:${messageId ?? ''}`;
  const pending = triggers.get(key);
  if (pending) {
    const repeats = pending.actions.some(({ kind }) => kind === action.kind);
    if (!repeats) {
      pending.actions.push(action);
      markTimeout(guild.id, pending, action);
      return;
    }
    // Blocked messages may have no ID. A repeated action then denotes another match.
    if (messageId) return;
  }
  const accepted = admitLaterModEvent(guild.id, 'automod');
  const trigger: PendingTrigger = { userId, actions: [action] };
  // A dropped trigger is still collected, so its other actions are not counted as new triggers.
  triggers.set(key, trigger);
  const collected = (async () => {
    try {
      if (autoModLimits.collectMs > 0) await sleep(autoModLimits.collectMs);
    } finally {
      if (triggers.get(key) === trigger) triggers.delete(key);
    }
  })();
  if (!accepted) {
    await collected;
    return false;
  }
  // Queued now, at the trigger's time: the card keeps its place while its actions are collected
  // and its rule is named. Its audience may change before this card reaches the front.
  trigger.delivery = sendAdmittedModEvent(
    guild.id,
    async () => {
      await collected;
      const name = await ruleName(execution);
      if (!route.allowed()) return undefined;
      return {
        type: 'automod',
        ruleId,
        ruleName: name,
        userId,
        channelId,
        actions: trigger.actions,
      };
    },
    route,
  );
  markTimeout(guild.id, trigger, action);
  return trigger.delivery;
}
