import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type AutoModerationActionExecution,
  AutoModerationActionType,
  type Guild,
  type GuildAuditLogsEntry,
} from 'discord.js';
import { canLogChannelSignal } from './message-audience.js';
import { logNoisyModEvent, type ModerationNotice } from './message-budget.js';

type AuditFacts = Pick<
  GuildAuditLogsEntry,
  'action' | 'changes' | 'createdTimestamp' | 'executorId' | 'id' | 'targetId'
>;

function auditTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function auditLogNotice(entry: AuditFacts, botId: string): ModerationNotice | undefined {
  const { createdTimestamp, executorId, targetId } = entry;
  if (!executorId || executorId === botId || !targetId) return;

  let title: string;
  let until: number | undefined;
  switch (entry.action) {
    case AuditLogEvent.MemberKick:
      title = 'Member kicked';
      break;
    case AuditLogEvent.MemberBanAdd:
      title = 'Member banned';
      break;
    case AuditLogEvent.MemberBanRemove:
      title = 'Member unbanned';
      break;
    case AuditLogEvent.MemberUpdate: {
      const change = entry.changes.find(({ key }) => key === 'communication_disabled_until');
      if (!change) return;
      const before = auditTimestamp(change.old);
      const wasActive = before !== undefined && before > createdTimestamp;
      until = auditTimestamp(change.new);
      if (until !== undefined && until > createdTimestamp && until !== before) {
        title = wasActive ? 'Member timeout changed' : 'Member timed out';
      } else if (
        wasActive &&
        (change.new == null || (until !== undefined && until <= createdTimestamp))
      ) {
        title = 'Member timeout removed';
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

  const lines = [
    'Source: Discord audit log',
    `Actor ID: \`${executorId}\``,
    `Target user ID: \`${targetId}\``,
    `Audit entry ID: \`${entry.id}\``,
  ];
  if (until !== undefined) lines.push(`Until: <t:${Math.floor(until / 1000)}:f>`);
  return { type: 'moderation_notice', title, lines };
}

const autoModTimeoutMs = 10_000;
/** How far apart the AutoMod timeout's expected end and the audit entry's `until` may be. */
const untilToleranceMs = 5_000;

declare module '@sapphire/pieces' {
  interface Container {
    /** `guildId:userId` to the AutoMod timeout whose card was accepted, and when to forget it. */
    moderationAutoModTimeouts?: Map<string, { forgetAt: number; until: number }>;
  }
}

// On the container so every loaded copy of this module shares it.
const autoModTimeouts = () => {
  container.moderationAutoModTimeouts ??= new Map();
  return container.moderationAutoModTimeouts;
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
  const notice = auditLogNotice(entry, botId);
  if (!notice) return;
  // Discord may also record an AutoMod timeout as a member update. Only this order is handled: an
  // audit entry that arrives before the AutoMod event still gets its own card.
  if (notice.title === 'Member timed out') {
    const change = entry.changes.find(({ key }) => key === 'communication_disabled_until');
    if (repeatsAutoModTimeout(guild.id, entry, auditTimestamp(change?.new))) return;
  }
  const options = { bucket: 'audit', at: entry.createdTimestamp } as const;
  return logNoisyModEvent(guild.id, () => notice, options);
}

const autoModTitles: Partial<Record<AutoModerationActionType, string>> = {
  [AutoModerationActionType.BlockMessage]: 'AutoMod blocked a message',
  [AutoModerationActionType.SendAlertMessage]: 'AutoMod sent an alert',
  [AutoModerationActionType.Timeout]: 'AutoMod timed out a member',
  [AutoModerationActionType.BlockMemberInteraction]: 'AutoMod blocked member interaction',
};

export function onModAutoModExecution(execution: AutoModerationActionExecution) {
  const { action, channelId, guild, ruleId, userId } = execution;
  const title = autoModTitles[action.type];
  // Unknown/private sources are not eligible even for the metadata of a rule match.
  if (!title || !channelId || !canLogChannelSignal(container.db, guild, channelId)) return;
  const options = {
    bucket: 'automod' as const,
    // Only an AutoMod card accepted for sending may stand in for the audit card, or the timeout
    // leaves no trace. Accepted is not delivered: a failed send loses both.
    onAccepted:
      action.type === AutoModerationActionType.Timeout && action.metadata.durationSeconds
        ? () => rememberAutoModTimeout(guild.id, userId, action.metadata.durationSeconds ?? 0)
        : undefined,
  };
  return logNoisyModEvent(
    guild.id,
    () => ({
      type: 'moderation_notice',
      title,
      lines: [
        'Source: Discord AutoMod',
        `Rule ID: \`${ruleId}\``,
        `Target user ID: \`${userId}\``,
        `Channel ID: \`${channelId}\``,
      ],
    }),
    options,
  );
}
