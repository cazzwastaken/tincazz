import { Command } from '@sapphire/framework';
import { ApplicationCommandType } from 'discord.js';
import { createAiChatDeps, explainMessage } from '../../features/ai-chat/index.js';
import { serverOnly } from '../../features/install/index.js';

/** The name of the message context menu command (right-click a message > Apps). */
const menuName = 'Explain this';

/**
 * The AI "Explain this" menu. Its name is `ai-explain` on purpose: the AI chat listener leaves
 * "@bot <command>" to commands, so a command named `explain` would swallow "@bot explain this
 * code". It has no slash form and no prefix form.
 */
export class AiExplainCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'ai-explain', description: 'Explain a message with AI' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(menuName)
        .setType(ApplicationCommandType.Message)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts),
    );
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isMessageContextMenuCommand()) return;
    return explainMessage(interaction, createAiChatDeps(this.container));
  }
}
