import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import {
  type ButtonInteraction,
  PermissionFlagsBits,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import {
  decodeSettingsSection,
  isSettingsSectionId,
  type SettingsSection,
  settingsCard,
  settingsNeedsManageServer,
} from '../features/settings/index.js';
import { buildSettingsView } from '../features/settings/view.js';
import { cardReply, errorReply } from '../features/ui/index.js';

/** The section menu of `/settings show`: replaces the card with the chosen section. */
export class SettingsSectionSelectHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, {
      ...options,
      interactionHandlerType: InteractionHandlerTypes.MessageComponent,
    });
  }

  public override parseServer(interaction: ButtonInteraction | StringSelectMenuInteraction) {
    if (!interaction.isStringSelectMenu() || !isSettingsSectionId(interaction.customId)) {
      return this.none();
    }
    const section = decodeSettingsSection(interaction.values[0]);
    return section ? this.some<SettingsSection>(section) : this.none();
  }

  public override async run(interaction: StringSelectMenuInteraction, section: SettingsSection) {
    // Checked on every press: the permission may be gone since the card was posted.
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply(errorReply(settingsNeedsManageServer));
    }
    const view = buildSettingsView(
      this.container.db,
      interaction.guild,
      interaction.guildId as string,
    );
    return interaction.update(cardReply(settingsCard(view, section)));
  }
}
