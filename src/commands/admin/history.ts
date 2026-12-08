import type { Command } from '@sapphire/framework';
import { ApplicationCommandType, type UserContextMenuCommandInteraction } from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import {
  historyMenu,
  ModerationCommand,
  memberCommandSpecs,
} from '../../features/moderation/index.js';

/** The name of the user context menu (right-click a user > Apps) that opens their history. */
const historyMenuName = 'Mod history';

/**
 * The `/history` command and its `?history` form, plus the "Mod history" user menu that opens
 * the same private history.
 */
export class HistoryCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, memberCommandSpecs.history);
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    super.registerApplicationCommands(registry);
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(historyMenuName)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        // Like `/history`: hidden by default, and the history checks staff permissions when it
        // runs.
        .setDefaultMemberPermissions(memberCommandSpecs.history.permissions),
    );
  }

  public override async contextMenuRun(interaction: UserContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    return historyMenu(interaction, this.container.db);
  }
}
