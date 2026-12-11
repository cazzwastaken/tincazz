import { Events, Listener } from '@sapphire/framework';
import type { Message } from 'discord.js';
import { answerMention, buildCommandSummary } from '../features/ai-chat/index.js';

export class AiChatListener extends Listener {
  /** Built once, after the commands are loaded: the same text keeps the prompt cacheable. */
  private commandSummary: string | undefined;

  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AiChat', event: Events.MessageCreate });
  }

  public override async run(message: Message) {
    const { aiChat: runtime, db, logger, stores } = this.container;
    // No API key, no feature: every other path in the bot stays off the network.
    if (!runtime) return;
    const botId = message.client.user?.id;
    if (!botId) return;
    const commands = stores.get('commands');
    this.commandSummary ??= buildCommandSummary([...commands.values()]);
    try {
      await answerMention(message, {
        db,
        runtime,
        botId,
        ...(this.commandSummary ? { commandSummary: this.commandSummary } : {}),
        isCommand: (word) => commands.has(word) || commands.aliases.has(word),
        prefix: this.container.client.options.defaultPrefix,
        logger,
      });
    } catch (error) {
      logger.error(`AI chat failed (${error instanceof Error ? error.name : 'error'})`);
    }
  }
}
