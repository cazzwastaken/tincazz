import { type ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';
import { isHoneypotChannel } from '../honeypot/index.js';
import { aiChat, menuReplies } from './config.js';
import { editPayload, privately } from './edit.js';
import { interactionAsMessage } from './interaction-message.js';
import { type AiChatDeps, type AnswerOutcome, answerMention, type SkipReason } from './respond.js';
import { aiChatAllowed } from './store.js';

/** What a skipped question tells the person who used the menu. */
export function skippedText(reason: SkipReason): string {
  switch (reason) {
    case 'failed':
      return menuReplies.failed;
    case 'cooldown':
      return menuReplies.cooldown;
    case 'rate':
      return menuReplies.busy;
    // Quiet means the day's budget ran out and the notice already went out.
    case 'quiet':
    case 'budget':
      return menuReplies.budget;
    case 'honeypot':
    case 'not_allowed':
      return menuReplies.off;
    default:
      return menuReplies.cannot;
  }
}

/** A message in a link or an ID: `https://discord.com/channels/<guild>/<channel>/<message>` or the ID. */
export function parseMessageRef(
  text: string,
): { messageId: string; guildId?: string; channelId?: string } | undefined {
  const trimmed = text.trim();
  if (/^\d{15,25}$/.test(trimmed)) return { messageId: trimmed };
  const link =
    /^<?https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{15,25})\/(\d{15,25})\/(\d{15,25})\/?>?$/.exec(
      trimmed,
    );
  return link?.[1] && link[2] && link[3]
    ? { messageId: link[3], guildId: link[1], channelId: link[2] }
    : undefined;
}

const readPermissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];

/**
 * `/explain`: asks the model about a message of this channel, through the same path, limits and
 * budget as an @-mention, and answers in the channel. Every refusal is private. What needs no
 * network is checked first, then it defers, then it fetches the message: a fetch can outlast the
 * three seconds an interaction gets. Without a deps (AI chat off) it says so.
 */
export async function explainMessage(
  interaction: ChatInputCommandInteraction,
  deps: AiChatDeps | undefined,
  messageId: string,
) {
  const { guildId, channel } = interaction;
  if (!deps || !guildId || !channel) {
    return interaction.reply(privately(menuReplies.unavailable));
  }
  if (
    isHoneypotChannel(deps.db, guildId, channel.id) ||
    !aiChatAllowed(deps.db, guildId, channel.id, channel, interaction.member)
  ) {
    return interaction.reply(privately(menuReplies.off));
  }
  // The bot can often read what the member cannot: answered like a message that is not there.
  if (!interaction.memberPermissions?.has(readPermissions)) {
    return interaction.reply(privately(menuReplies.badMessage));
  }
  if (!interaction.appPermissions.has(readPermissions)) {
    return interaction.reply(privately(menuReplies.cannot));
  }

  // Public, for the answer. The answer can also take far longer than three seconds.
  await interaction.deferReply();
  // Drops the "thinking" placeholder and says why, privately.
  const refuse = async (text: string) => {
    await interaction.deleteReply().catch(() => undefined);
    return interaction.followUp(privately(text));
  };
  const target = await channel.messages.fetch(messageId).catch(() => undefined);
  if (!target) return refuse(menuReplies.badMessage);
  if (target.content.trim() === '' && target.embeds.length === 0) {
    return refuse(menuReplies.noText);
  }
  const message = interactionAsMessage(interaction, channel.id, {
    reference: target.id,
    reply: (options) => interaction.editReply(editPayload(options) as never),
    fetchReference: async () => target as never,
  });
  const outcome = await answerMention(message, deps, {
    question: aiChat.menu.question,
    quotedMaxChars: aiChat.menu.quotedMaxChars,
    viaInteraction: true,
  }).catch((error: unknown): AnswerOutcome => {
    // The error name only: it never needs the message.
    deps.logger.error(`AI chat menu failed (${error instanceof Error ? error.name : 'error'})`);
    return { status: 'skipped', reason: 'failed' };
  });
  if (outcome.status === 'answered') return;
  // Nothing was posted.
  return refuse(skippedText(outcome.reason));
}
