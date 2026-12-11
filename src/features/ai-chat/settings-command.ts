import {
  ActionRowBuilder,
  type ChatInputCommandInteraction,
  ModalBuilder,
  type ModalSubmitInteraction,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { logConfig } from '../logs/index.js';
import { settingsNeedsManageServer } from '../settings/cards.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { aiChat } from './config.js';
import { promptInputId, promptModalId } from './custom-ids.js';
import {
  addAiChatChannel,
  aiChatChannels,
  aiChatPrompt,
  cleanServerPrompt,
  removeAiChatChannel,
  setAiChatChannelContext,
  setAiChatEnabled,
  setAiChatPrompt,
} from './store.js';

const channelList = (ids: string[]) =>
  ids.length === 0 ? 'every channel' : ids.map((id) => `<#${id}>`).join(', ');

/** `/settings aichat set enabled:<bool>` */
export async function aiChatSetCommand(interaction: ChatInputCommandInteraction, db: Db) {
  const guildId = interaction.guildId as string;
  const enabled = interaction.options.getBoolean('enabled', true);
  const now = Date.now();
  const previous = setAiChatEnabled(db, guildId, enabled, now);
  if (previous === enabled) {
    return interaction.reply(errorReply(`AI chat is already ${enabled ? 'on' : 'off'}.`));
  }
  void logConfig(guildId, { type: 'ai_chat_toggled', actorId: interaction.user.id, enabled }, now);
  const where = channelList(aiChatChannels(db, guildId));
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        enabled
          ? `AI chat is on in ${where}. Mention me with a question and I'll answer.`
          : 'AI chat is off.',
      ),
      { ephemeral: true },
    ),
  );
}

/** `/settings aichat add channel:` */
export async function aiChatAddCommand(interaction: ChatInputCommandInteraction, db: Db) {
  const guildId = interaction.guildId as string;
  const channel = interaction.options.getChannel('channel', true);
  const now = Date.now();
  const result = addAiChatChannel(db, guildId, channel.id, now);
  if (result === 'exists') {
    return interaction.reply(errorReply(`<#${channel.id}> is already an AI chat channel.`));
  }
  if (result === 'full') {
    return interaction.reply(
      errorReply(`You can list at most ${aiChat.maxChannels} AI chat channels.`),
    );
  }
  void logConfig(
    guildId,
    { type: 'ai_chat_channel_added', actorId: interaction.user.id, channelId: channel.id },
    now,
  );
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        `AI chat is limited to ${channelList(aiChatChannels(db, guildId))}. It still needs turning on with \`/settings aichat set\`.`,
      ),
      { ephemeral: true },
    ),
  );
}

/** `/settings aichat remove channel:` */
export async function aiChatRemoveCommand(interaction: ChatInputCommandInteraction, db: Db) {
  const guildId = interaction.guildId as string;
  const channel = interaction.options.getChannel('channel', true);
  if (!removeAiChatChannel(db, guildId, channel.id)) {
    return interaction.reply(errorReply(`<#${channel.id}> isn't an AI chat channel.`));
  }
  void logConfig(guildId, {
    type: 'ai_chat_channel_removed',
    actorId: interaction.user.id,
    channelId: channel.id,
  });
  const left = aiChatChannels(db, guildId);
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        left.length === 0
          ? `Removed <#${channel.id}>. With no channels listed, AI chat answers in every channel (while it is on).`
          : `Removed <#${channel.id}>. AI chat is limited to ${channelList(left)}.`,
      ),
      { ephemeral: true },
    ),
  );
}

/** `/settings aichat prompt`: a form holding the server's instructions; submitting it empty clears them. */
export async function aiChatPromptCommand(interaction: ChatInputCommandInteraction, db: Db) {
  const current = aiChatPrompt(db, interaction.guildId as string);
  const input = new TextInputBuilder()
    .setCustomId(promptInputId)
    .setLabel('How the bot behaves here (empty to clear)')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(aiChat.maxPromptChars)
    .setPlaceholder('E.g. "You are Kit, a dry-witted helper for our game modding server."');
  if (current) input.setValue(current);
  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(promptModalId)
      .setTitle('AI chat instructions')
      .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input)),
  );
}

/** The submitted form of `/settings aichat prompt`. */
export async function aiChatPromptSubmit(interaction: ModalSubmitInteraction, db: Db) {
  // Checked again: the permission may be gone since the form was opened.
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply(errorReply(settingsNeedsManageServer));
  }
  const guildId = interaction.guildId as string;
  const raw = interaction.fields.getTextInputValue(promptInputId);
  const cleaned = cleanServerPrompt(raw);
  const length = Array.from(cleaned).length;
  if ((aiChatPrompt(db, guildId) ?? '') === cleaned) {
    return interaction.reply(
      errorReply(
        length === 0
          ? 'There were no instructions to clear.'
          : 'Those are already the instructions.',
      ),
    );
  }
  setAiChatPrompt(db, guildId, raw, Date.now());
  void logConfig(guildId, { type: 'ai_chat_prompt_changed', actorId: interaction.user.id, length });
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        length === 0
          ? 'AI chat instructions cleared. The bot answers with its defaults only.'
          : `AI chat instructions saved (${length} of ${aiChat.maxPromptChars} characters). They apply to the next question.`,
      ),
      { ephemeral: true },
    ),
  );
}

/** `/settings aichat context enabled:<bool>` */
export async function aiChatContextCommand(interaction: ChatInputCommandInteraction, db: Db) {
  const guildId = interaction.guildId as string;
  const enabled = interaction.options.getBoolean('enabled', true);
  const now = Date.now();
  const previous = setAiChatChannelContext(db, guildId, enabled, now);
  if (previous === enabled) {
    return interaction.reply(
      errorReply(`Reading recent messages is already ${enabled ? 'on' : 'off'}.`),
    );
  }
  void logConfig(
    guildId,
    { type: 'ai_chat_context_toggled', actorId: interaction.user.id, enabled },
    now,
  );
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        enabled
          ? `When a question is about the conversation ("summarize the last hour", "what are they arguing about"), I now read the last ${aiChat.channelContext.fetchLimit} messages of that channel. They are sent to the AI provider with the question and are not stored.`
          : 'I no longer read recent channel messages.',
      ),
      { ephemeral: true },
    ),
  );
}
