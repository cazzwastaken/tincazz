import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type AutoModerationActionExecution,
  AutoModerationActionType,
  type Guild,
  type GuildAuditLogsEntry,
} from 'discord.js';
import type { AuditAction, AutoModActionFacts, ModEvent } from '../logs/index.js';
import { canLogChannelSignal } from './message-audience.js';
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
  ruleId: string;
  userId: string;
  channelId: string;
  actions: AutoModActionFacts[];
  /** The card was admitted by the budget, so a timeout in it may stand in for its audit card. */
  accepted: boolean;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** `guildId:userId` to the AutoMod timeout whose card was accepted, and when to forget it. */
    moderationAutoModTimeouts?: Map<string, { forgetAt: number; until: number }>;
    /** `guildId:ruleId:userId` to the AutoMod actions still being collected into one card. */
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

function rememberAutoModTimeout(
  guildId: string,
  userId: string,
  durationSeconds: number,
  now = Date.now(),
) {
  const timeouts = autoModTimeouts();
  for (const [key, { forgetAt }] of timeouts) {
    if (forgetAt > now) break;
    timeouts.delete(key);
  }
  const key = `${guildId}:${userId}`;
  timeouts.delete(key);
  timeouts.set(key, { forgetAt: now + autoModTimeoutMs, until: now + durationSeconds * 1000 });
}

type TimeoutEntry = Pick<GuildAuditLogsEntry, 'executor' | 'executorId' | 'targetId'>;

/**
 * Whether a timeout audit entry repeats an AutoMod timeout that already has a card: one for the
 * same member in the last few seconds, ending at the same time, set by someone who is not a
 * moderator. discord.js only knows the executor when the user is cached, so an unknown executor
 * is judged by the timing alone; a cached human other than the member is always a moderator.
 */
function repeatsAutoModTimeout(guildId: string, entry: TimeoutEntry, until: number | undefined) {
  const { executor, executorId, targetId } = entry;
  if (!targetId || until === undefined) return false;
  const remembered = autoModTimeouts().get(`${guildId}:${targetId}`);
  if (!remembered || remembered.forgetAt <= Date.now()) return false;
  if (Math.abs(remembered.until - until) > untilToleranceMs) return false;
  // A member cannot time themselves out: as the executor, they stand for AutoMod acting on them.
  if (executorId === targetId || !executor) return true;
  return executor.bot || executor.system;
}

export function onModAuditEntry(entry: GuildAuditLogsEntry, guild: Guild) {
  const botId = container.client.user?.id;
  if (!botId) return;
  const event = auditLogEvent(entry, botId);
  if (!event) return;
  // Discord may also record an AutoMod timeout as a member update. Only this order is handled: an
  // audit entry that arrives before the AutoMod event still gets its own card.
  if (event.action === 'timeout' && repeatsAutoModTimeout(guild.id, entry, event.until)) return;
  const options = { bucket: 'audit', at: entry.createdTimestamp } as const;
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

function markTimeout(guildId: string, trigger: PendingTrigger) {
  const timeout = trigger.actions.find((action) => action.kind === 'timeout');
  if (trigger.accepted && timeout?.kind === 'timeout' && timeout.seconds) {
    rememberAutoModTimeout(guildId, trigger.userId, timeout.seconds);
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
  if (!action || !channelId || !canLogChannelSignal(container.db, guild, channelId)) return;

  const triggers = pendingTriggers();
  const key = `${guild.id}:${channelId}:${ruleId}:${userId}:${messageId ?? ''}`;
  const pending = triggers.get(key);
  if (pending) {
    if (!pending.actions.some(({ kind }) => kind === action.kind)) pending.actions.push(action);
    markTimeout(guild.id, pending);
    return;
  }
  const accepted = admitLaterModEvent(guild.id, 'automod');
  const trigger: PendingTrigger = { ruleId, userId, channelId, actions: [action], accepted };
  // A dropped trigger is still collected, so its other actions are not counted as new triggers.
  triggers.set(key, trigger);
  markTimeout(guild.id, trigger);
  const collected = (async () => {
    try {
      if (autoModLimits.collectMs > 0) await sleep(autoModLimits.collectMs);
    } finally {
      triggers.delete(key);
    }
  })();
  if (!accepted) {
    await collected;
    return false;
  }
  // Queued now, at the trigger's time: the card keeps its place while its actions are collected
  // and its rule is named. Its audience may change before this card reaches the front.
  await sendAdmittedModEvent(guild.id, async () => {
    await collected;
    const name = await ruleName(execution);
    if (!canLogChannelSignal(container.db, guild, channelId)) return undefined;
    return {
      type: 'automod',
      ruleId,
      ruleName: name,
      userId,
      channelId,
      actions: trigger.actions,
    };
  });
  return true;
}
