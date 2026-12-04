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

declare module '@sapphire/pieces' {
  interface Container {
    /** `guildId:userId` to expiry, for AutoMod timeouts whose card was just accepted. */
    moderationAutoModTimeouts?: Map<string, number>;
  }
}

// On the container so every loaded copy of this module shares it.
const autoModTimeouts = () => {
  container.moderationAutoModTimeouts ??= new Map();
  return container.moderationAutoModTimeouts;
};

function rememberAutoModTimeout(guildId: string, userId: string, now = Date.now()) {
  const timeouts = autoModTimeouts();
  for (const [key, expiry] of timeouts) {
    if (expiry > now) break;
    timeouts.delete(key);
  }
  const key = `${guildId}:${userId}`;
  timeouts.delete(key);
  timeouts.set(key, now + autoModTimeoutMs);
}

function recentAutoModTimeout(guildId: string, userId: string, now = Date.now()) {
  return (autoModTimeouts().get(`${guildId}:${userId}`) ?? 0) > now;
}

export function onModAuditEntry(entry: GuildAuditLogsEntry, guild: Guild) {
  const botId = container.client.user?.id;
  if (!botId) return;
  const notice = auditLogNotice(entry, botId);
  if (!notice) return;
  // Discord may also record an AutoMod timeout as a member update. Only this order is handled: an
  // audit card that arrives first is already posted by the time the AutoMod event comes in.
  if (
    notice.title === 'Member timed out' &&
    entry.targetId &&
    recentAutoModTimeout(guild.id, entry.targetId)
  ) {
    return;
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
    // Only a posted AutoMod card may stand in for the audit card, or the timeout leaves no trace.
    onAccepted:
      action.type === AutoModerationActionType.Timeout
        ? () => rememberAutoModTimeout(guild.id, userId)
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
