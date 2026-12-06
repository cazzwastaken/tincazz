import { type APIMessage, MessageFlags, MessageType } from 'discord.js';
import type { DynoCaseInput } from './cases.js';
import { memberLimits, parseModerationUserId } from './member-inputs.js';
import { plainText } from './staff-text.js';

const dynoId = '161660517914509312';
const importedActions: Record<string, DynoCaseInput['action']> = {
  Ban: 'ban',
  Unban: 'unban',
  Kick: 'kick',
  Warn: 'warn',
};
const unsupportedActions = ['Softban', 'Mute', 'Unmute', 'Role Persist', 'Remove Persist'] as const;
type UnsupportedAction = (typeof unsupportedActions)[number];

const caseAuthor = /^Case [1-9]\d* \| ([^|]+) \| (.+)$/u;
const mention = /^<@!?(\d+)>$/u;
const footerId = /^ID: (\d+)$/u;
const minutes = /^\d+ minutes$/u;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/u;

export type DynoMessage = Pick<
  APIMessage,
  | 'id'
  | 'channel_id'
  | 'author'
  | 'webhook_id'
  | 'flags'
  | 'type'
  | 'message_reference'
  | 'content'
  | 'attachments'
  | 'embeds'
> & { guild_id?: string };

type Parsed =
  | { kind: 'unrelated' | 'unknown' }
  | { kind: 'unsupported'; action: UnsupportedAction }
  | { kind: 'case'; entry: DynoCaseInput };

/** The template in legacy Dyno's `ModUtils.log`; not a parser for newer or custom cards. */
export function parseDynoMessage(message: DynoMessage, guildId: string, channelId: string): Parsed {
  if (
    message.channel_id !== channelId ||
    (message.guild_id !== undefined && message.guild_id !== guildId) ||
    message.author.id !== dynoId ||
    message.author.bot !== true ||
    message.webhook_id !== undefined ||
    ((message.flags ?? 0) & (MessageFlags.Crossposted | MessageFlags.IsCrosspost)) !== 0 ||
    message.type !== MessageType.Default ||
    message.message_reference !== undefined
  ) {
    return { kind: 'unrelated' };
  }
  const [embed] = message.embeds;
  if (
    message.content !== '' ||
    message.attachments.length !== 0 ||
    message.embeds.length !== 1 ||
    embed?.type !== 'rich' ||
    embed.title !== undefined ||
    embed.description !== undefined ||
    embed.url !== undefined ||
    embed.image !== undefined ||
    embed.thumbnail !== undefined ||
    embed.video !== undefined ||
    embed.provider !== undefined ||
    !embed.fields ||
    !embed.timestamp ||
    !timestamp.test(embed.timestamp)
  ) {
    return { kind: 'unknown' };
  }
  const [, kind, userName] = caseAuthor.exec(embed.author?.name ?? '') ?? [];
  const target = footerId.exec(embed.footer?.text ?? '')?.[1];
  const [user, moderator] = embed.fields;
  const actor = mention.exec(moderator?.value ?? '')?.[1];
  const targetId = target && parseModerationUserId(target);
  const actorId = actor && parseModerationUserId(actor);
  const createdAt = Date.parse(embed.timestamp);
  if (
    !kind ||
    !targetId ||
    !actorId ||
    !parseModerationUserId(message.id) ||
    !Number.isFinite(createdAt) ||
    user?.name !== 'User' ||
    moderator?.name !== 'Moderator' ||
    (mention.exec(user.value)?.[1] ?? (user.value === userName ? targetId : undefined)) !== targetId
  ) {
    return { kind: 'unknown' };
  }

  // The source pushes optional Length, Role and Reason fields once, in that order.
  let field = 2;
  const length = embed.fields[field]?.name === 'Length' ? embed.fields[field++] : undefined;
  const role = embed.fields[field]?.name === 'Role' ? embed.fields[field++] : undefined;
  const reason = embed.fields[field]?.name === 'Reason' ? embed.fields[field++] : undefined;
  if (field !== embed.fields.length || (length && !minutes.test(length.value))) {
    return { kind: 'unknown' };
  }
  const unsupported = unsupportedActions.find((name) => name === kind);
  if (unsupported) return { kind: 'unsupported', action: unsupported };
  if (!Object.hasOwn(importedActions, kind)) return { kind: 'unknown' };
  const action = importedActions[kind];
  if (!action || role || (length && action !== 'ban')) return { kind: 'unknown' };
  return {
    kind: 'case',
    entry: {
      action,
      actorId,
      targetId,
      messageId: message.id,
      createdAt,
      reason: plainText(reason?.value ?? '', memberLimits.textLength) || 'No reason provided.',
    },
  };
}
