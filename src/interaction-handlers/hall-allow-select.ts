import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import {
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  PermissionFlagsBits,
} from 'discord.js';
import { quarantineRefusal } from '../features/antinuke/store.js';
import {
  type AllowSelectId,
  decodeAllowSelectId,
  hallAllowSelect,
} from '../features/halloffame/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { settingsNeedsManageServer } from '../features/settings/cards.js';
import { errorReply } from '../features/ui/index.js';

/** The multi-channel select of `/settings halloffame allow` and `disallow`. */
export class HallAllowSelectHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, {
      ...options,
      interactionHandlerType: InteractionHandlerTypes.MessageComponent,
    });
  }

  public override parseServer(interaction: ButtonInteraction | ChannelSelectMenuInteraction) {
    if (!interaction.isChannelSelectMenu()) return this.none();
    const id = decodeAllowSelectId(interaction.customId);
    return id ? this.some<AllowSelectId>(id) : this.none();
  }

  public override async run(interaction: ChannelSelectMenuInteraction, id: AllowSelectId) {
    // Checked again here: the permission may be gone since the select was posted.
    const allowed =
      interaction.user.id === id.userId &&
      interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
    if (!allowed) return interaction.reply(errorReply(settingsNeedsManageServer));
    const quarantined = quarantineRefusal(
      this.container.db,
      interaction.guildId as string,
      interaction.user.id,
    );
    if (quarantined) return interaction.reply(errorReply(quarantined));
    return hallAllowSelect(interaction, id.action, {
      db: this.container.db,
      logger: this.container.logger,
    });
  }
}
