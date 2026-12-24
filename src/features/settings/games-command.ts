import type { ChatInputCommandInteraction } from 'discord.js';
import { honeypotTaken, isHoneypotChannel } from '../honeypot/index.js';
import { logConfig } from '../logs/index.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import type { SettingsDeps } from './deps.js';
import {
  addGameChannel,
  clearGameChannels,
  gameChannels,
  removeGameChannel,
} from './game-channels.js';

/** The `/settings games` subcommands; the store and the gate are in `game-channels.ts`. */

export async function gamesAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const channel = interaction.options.getChannel('channel', true);
  const guildId = interaction.guildId as string;
  if (isHoneypotChannel(db, guildId, channel.id)) {
    return interaction.reply(errorReply(honeypotTaken(channel.id, 'a game channel')));
  }
  const now = Date.now();
  const result = addGameChannel(db, guildId, channel.id, now);
  if (result === 'exists') {
    return interaction.reply(errorReply(`<#${channel.id}> is already a game channel.`));
  }
  if (result === 'full') {
    return interaction.reply(errorReply('You can list at most 25 game channels.'));
  }
  void logConfig(
    guildId,
    { type: 'game_channel_allowed', actorId: interaction.user.id, channelId: channel.id },
    now,
  );
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        `Games are now limited to ${gameChannels(db, guildId)
          .map((id) => `<#${id}>`)
          .join(', ')}.`,
      ),
      { ephemeral: true },
    ),
  );
}

export async function gamesRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const channel = interaction.options.getChannel('channel', true);
  const guildId = interaction.guildId as string;
  if (!removeGameChannel(db, guildId, channel.id)) {
    return interaction.reply(errorReply(`<#${channel.id}> isn't a game channel.`));
  }
  void logConfig(guildId, {
    type: 'game_channel_removed',
    actorId: interaction.user.id,
    channelId: channel.id,
  });
  const left = gameChannels(db, guildId);
  const text =
    left.length === 0
      ? `Removed <#${channel.id}>. Games are paused until you add a channel with \`/settings games add\` or use \`/settings games reset\`.`
      : `Removed <#${channel.id}>. Games are limited to ${left.map((id) => `<#${id}>`).join(', ')}.`;
  return interaction.reply(cardReply(card(accents.brand, text), { ephemeral: true }));
}

export async function gamesResetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const now = Date.now();
  if (!clearGameChannels(db, guildId, now)) {
    return interaction.reply(errorReply('Games are already allowed in every channel.'));
  }
  void logConfig(guildId, { type: 'game_channels_reset', actorId: interaction.user.id }, now);
  return interaction.reply(
    cardReply(card(accents.brand, 'Games can be played in every channel again.'), {
      ephemeral: true,
    }),
  );
}
