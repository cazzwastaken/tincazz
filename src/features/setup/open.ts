import {
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { quarantineRefusal } from '../antinuke/store.js';
import { cardReply, errorReply } from '../ui/index.js';
import { type SetupState, setupCard, setupNeedsManageServer, setupNeedsServer } from './cards.js';

/** Answers `/setup` or a press on the welcome with a private setup card bound to that person. */
export function openSetup(
  interaction: ChatInputCommandInteraction | ButtonInteraction | StringSelectMenuInteraction,
  db: Db,
  state: SetupState,
) {
  const { guild, user } = interaction;
  if (!guild?.available) return interaction.reply(errorReply(setupNeedsServer));
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply(errorReply(setupNeedsManageServer));
  }
  const quarantined = quarantineRefusal(db, guild.id, user.id);
  if (quarantined) return interaction.reply(errorReply(quarantined));
  const origin = { actorId: user.id, originId: interaction.id };
  return interaction.reply(cardReply(setupCard(db, guild, origin, state), { ephemeral: true }));
}
