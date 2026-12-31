import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { Interaction, MessageComponentInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import {
  openSetup,
  presetDraft,
  quickPresets,
  type SetupState,
  welcomeControls,
} from '../features/setup/index.js';

/** The welcome's menu and buttons: each opens a private `/setup` card and leaves the welcome be. */
export class WelcomeComponentsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, {
      ...options,
      interactionHandlerType: InteractionHandlerTypes.MessageComponent,
    });
  }

  public override parseServer(interaction: MessageComponentInteraction) {
    const { customId } = interaction;
    if (interaction.isButton()) {
      if (customId === welcomeControls.quick) return this.some<SetupState>({ page: 'quick' });
      if (customId === welcomeControls.more) return this.some<SetupState>({ page: 'logs' });
    } else if (interaction.isStringSelectMenu() && customId === welcomeControls.use) {
      const preset = quickPresets.find((value) => value === interaction.values[0]);
      if (preset) return this.some<SetupState>({ page: 'quick', quick: presetDraft(preset) });
    }
    return this.none();
  }

  public override async run(interaction: Interaction, state: SetupState) {
    if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
    return openSetup(interaction, this.container.db, state);
  }
}
