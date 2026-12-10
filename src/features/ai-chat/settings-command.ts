import type { ChatInputCommandInteraction } from 'discord.js';
import type { Db } from '../../db/index.js';
import { logConfig } from '../logs/index.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { aiChat } from './config.js';
import {
  addAiChatChannel,
  aiChatChannels,
  removeAiChatChannel,
  setAiChatEnabled,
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
