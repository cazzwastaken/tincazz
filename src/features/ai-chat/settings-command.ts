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
import { quarantineRefusal } from '../antinuke/store.js';
import { logConfig } from '../logs/index.js';
import { settingsNeedsManageServer } from '../settings/cards.js';
import type { SettingsDeps } from '../settings/deps.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { aiChat } from './config.js';
import { promptInputId, promptModalId } from './custom-ids.js';
import {
  addAiChatChannel,
  aiChatBypassRole,
  aiChatChannels,
  aiChatPrompt,
  cleanServerPrompt,
  removeAiChatChannel,
  setAiChatBypassRole,
  setAiChatChannelContext,
  setAiChatEnabled,
  setAiChatPrompt,
  setAiChatServerInfo,
} from './store.js';

const channelList = (ids: string[]) =>
  ids.length === 0 ? 'every channel' : ids.map((id) => `<#${id}>`).join(', ');

/** `/settings aichat set enabled:<bool>` */
export async function aiChatSetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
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
export async function aiChatAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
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
export async function aiChatRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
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

/** `/settings aichat bypass role:`: members with the role are answered in every channel; no role clears it. */
export async function aiChatBypassCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const role = interaction.options.getRole('role');
  const now = Date.now();
  if (!role) {
    const previous = setAiChatBypassRole(db, guildId, undefined, now);
    if (previous === undefined) {
      return interaction.reply(errorReply('There is no AI chat bypass role to clear.'));
    }
    void logConfig(
      guildId,
      { type: 'ai_chat_bypass_role_cleared', actorId: interaction.user.id, roleId: previous },
      now,
    );
    return interaction.reply(
      cardReply(
        card(
          accents.brand,
          `Cleared the AI chat bypass role. Everyone gets answers only in ${channelList(aiChatChannels(db, guildId))}.`,
        ),
        { ephemeral: true },
      ),
    );
  }
  // @everyone would make the channel list mean nothing.
  if (role.id === guildId) {
    return interaction.reply(
      errorReply(
        'Pick a role other than @everyone. To answer in every channel, remove the listed channels.',
      ),
    );
  }
  if (aiChatBypassRole(db, guildId) === role.id) {
    return interaction.reply(errorReply(`<@&${role.id}> is already the AI chat bypass role.`));
  }
  const previous = setAiChatBypassRole(db, guildId, role.id, now);
  void logConfig(
    guildId,
    {
      type: 'ai_chat_bypass_role_set',
      actorId: interaction.user.id,
      roleId: role.id,
      ...(previous ? { previousRoleId: previous } : {}),
    },
    now,
  );
  const listed = aiChatChannels(db, guildId);
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        listed.length === 0
          ? `Members with <@&${role.id}> get answers in every channel. AI chat already answers everyone in every channel: it applies once you list channels with \`/settings aichat add\`.`
          : `Members with <@&${role.id}> now get answers in every channel, not only ${channelList(listed)}.`,
      ),
      { ephemeral: true },
    ),
  );
}

/** `/settings aichat prompt`: a form holding the server's instructions; submitting it empty clears them. */
export async function aiChatPromptCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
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
  const quarantined = quarantineRefusal(db, guildId, interaction.user.id);
  if (quarantined) return interaction.reply(errorReply(quarantined));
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
export async function aiChatContextCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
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

/** `/settings aichat serverinfo enabled:<bool>` */
export async function aiChatServerInfoCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const enabled = interaction.options.getBoolean('enabled', true);
  const now = Date.now();
  const previous = setAiChatServerInfo(db, guildId, enabled, now);
  if (previous === enabled) {
    return interaction.reply(
      errorReply(`Looking up the server is already ${enabled ? 'on' : 'off'}.`),
    );
  }
  void logConfig(
    guildId,
    { type: 'ai_chat_server_info_toggled', actorId: interaction.user.id, enabled },
    now,
  );
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        enabled
          ? "Questions may now look up this server's members, roles, channels and coin stats. What is looked up is sent to the AI provider and is not stored, except for what ends up in the answer. Warnings, timeouts and bans are never read."
          : 'Questions no longer look up anything in this server.',
      ),
      { ephemeral: true },
    ),
  );
}
