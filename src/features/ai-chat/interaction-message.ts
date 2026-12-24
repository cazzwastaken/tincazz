import { MessageReferenceType } from 'discord.js';
import type { EmbedPicture, ImageAttachment, StickerPicture } from './images.js';
import type { ReplyOptions } from './reply-options.js';
import type { AiChatMessage, QuotedMessage } from './respond.js';

/** What an interaction (a menu or a button) offers of the person, place and time. */
export interface InteractionLike {
  id: string;
  guildId: string | null;
  createdTimestamp: number;
  user: { id: string; username?: string | null; displayName?: string | null };
  member?: unknown;
  /** What the member may do in this channel (discord.js `memberPermissions`). */
  memberPermissions?: { has(permissions: bigint[]): boolean } | null;
  guild?: unknown;
  channel: unknown;
}

/**
 * An interaction presented as the message the question path reads, so a menu or a button asks
 * through exactly the same checks, limits, budget and memory as an @-mention. `reference` is the
 * message it is about; `reply` posts the answer (an interaction edit, not a new message).
 */
export function interactionAsMessage(
  interaction: InteractionLike,
  channelId: string,
  parts: {
    reference?: string;
    reply(options: ReplyOptions): Promise<unknown>;
    /** The files of the question being asked again, for a button that re-reads them. */
    attachments?: { values(): Iterable<ImageAttachment> };
    /** Its link previews and stickers, whose pictures are shown again too. */
    embeds?: readonly EmbedPicture[];
    stickers?: { values(): Iterable<StickerPicture> };
    fetchReference?: () => Promise<QuotedMessage>;
  },
): AiChatMessage {
  const member = interaction.member as { displayName?: string | null } | null | undefined;
  return {
    id: interaction.id,
    content: '',
    author: {
      bot: false,
      id: interaction.user.id,
      username: interaction.user.username,
      displayName: interaction.user.displayName,
    },
    guildId: interaction.guildId,
    channelId,
    createdTimestamp: interaction.createdTimestamp,
    member: member && 'displayName' in member ? member : null,
    // A raw member (no cached guild) has no display name but still lists its role IDs.
    askerRoles: interaction.member as AiChatMessage['askerRoles'],
    reference: parts.reference
      ? { messageId: parts.reference, type: MessageReferenceType.Default }
      : null,
    askerPermissions: interaction.memberPermissions ?? null,
    guild: interaction.guild as AiChatMessage['guild'],
    channel: interaction.channel as AiChatMessage['channel'],
    reply: parts.reply,
    ...(parts.attachments ? { attachments: parts.attachments } : {}),
    ...(parts.embeds ? { embeds: parts.embeds } : {}),
    ...(parts.stickers ? { stickers: parts.stickers } : {}),
    ...(parts.fetchReference ? { fetchReference: parts.fetchReference } : {}),
  };
}
