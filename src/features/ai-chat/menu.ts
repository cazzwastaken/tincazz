import {
  type MessageContextMenuCommandInteraction,
  MessageFlags,
  MessageReferenceType,
} from 'discord.js';
import { isHoneypotChannel } from '../honeypot/index.js';
import { aiChat, menuReplies } from './config.js';
import { editPayload } from './edit.js';
import { type AiChatDeps, type AiChatMessage, answerMention, type SkipReason } from './respond.js';
import { aiChatAllowed } from './store.js';

const privately = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const });

/** What a skipped question tells the person who used the menu. */
function skippedText(reason: SkipReason): string {
  switch (reason) {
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

/**
 * The "Explain this" message menu: asks the model about the message it was used on, through the
 * same path, limits and budget as an @-mention, and answers in the channel. Without a deps
 * (AI chat off) it says so privately.
 */
export async function explainMessage(
  interaction: MessageContextMenuCommandInteraction,
  deps: AiChatDeps | undefined,
) {
  const { guildId, channel, targetMessage: target } = interaction;
  if (!deps || !guildId || !channel) {
    return interaction.reply(privately(menuReplies.unavailable));
  }
  if (
    isHoneypotChannel(deps.db, guildId, channel.id) ||
    !aiChatAllowed(deps.db, guildId, channel.id, channel)
  ) {
    return interaction.reply(privately(menuReplies.off));
  }
  if (target.content.trim() === '' && target.embeds.length === 0) {
    return interaction.reply(privately(menuReplies.noText));
  }

  // The answer can take far longer than the three seconds an interaction gets.
  await interaction.deferReply();
  const message: AiChatMessage = {
    id: interaction.id,
    content: '',
    author: {
      bot: false,
      id: interaction.user.id,
      username: interaction.user.username,
      displayName: interaction.user.displayName,
    },
    guildId,
    channelId: channel.id,
    createdTimestamp: interaction.createdTimestamp,
    member: interaction.member && 'displayName' in interaction.member ? interaction.member : null,
    reference: { messageId: target.id, type: MessageReferenceType.Default },
    guild: interaction.guild,
    channel: channel as never,
    reply: (options) => interaction.editReply(editPayload(options) as never),
    fetchReference: async () => target as never,
  };
  const outcome = await answerMention(message, deps, {
    question: aiChat.menu.question,
    quotedMaxChars: aiChat.menu.quotedMaxChars,
    viaInteraction: true,
  });
  if (outcome.status === 'answered') return;
  // Nothing was posted: drop the "thinking" placeholder and say why, privately.
  await interaction.deleteReply().catch(() => undefined);
  return interaction.followUp(privately(skippedText(outcome.reason)));
}
