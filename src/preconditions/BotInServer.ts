import { type Command, Precondition } from '@sapphire/framework';
import type { ChatInputCommandInteraction, ContextMenuCommandInteraction } from 'discord.js';
import { addBotText, botMissing, utilityCommands } from '../features/install/index.js';

/**
 * Global: a server command used in a server without the bot (the app was added with only
 * `applications.commands`, or the bot was removed) is refused, so no server data is written for a
 * server the bot cannot see. Utilities run anywhere.
 */
export class BotInServerPrecondition extends Precondition {
  public constructor(context: Precondition.LoaderContext, options: Precondition.Options) {
    super(context, { ...options, position: 0 });
  }

  public override chatInputRun(interaction: ChatInputCommandInteraction, command: Command) {
    return this.check(interaction, command);
  }

  public override contextMenuRun(interaction: ContextMenuCommandInteraction, command: Command) {
    return this.check(interaction, command);
  }

  /** Prefix commands only arrive from servers the bot is in. */
  public override messageRun() {
    return this.ok();
  }

  private check(
    interaction: ChatInputCommandInteraction | ContextMenuCommandInteraction,
    command: Command,
  ) {
    if (utilityCommands.includes(command.name) || !botMissing(interaction)) return this.ok();
    return this.error({ message: addBotText });
  }
}
