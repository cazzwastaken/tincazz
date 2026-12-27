import type { ButtonInteraction, StringSelectMenuInteraction } from 'discord.js';
import { MessageFlags } from 'discord.js';
import { accents, card, cardReply } from '../ui/index.js';
import { pressRolePanel, rolePanelReplies } from './press.js';

/** Answers a press on a panel, privately, with what it changed. */
export async function answerRolePanelPress(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  panelId: number,
  roleId: string,
): Promise<unknown> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { guild } = interaction;
  const { ok, text } = guild
    ? await pressRolePanel(guild, {
        userId: interaction.user.id,
        messageId: interaction.message.id,
        panelId,
        roleId,
      })
    : { ok: false, text: rolePanelReplies.noMember };
  return interaction.editReply(cardReply(card(ok ? accents.brand : accents.error, text)));
}
