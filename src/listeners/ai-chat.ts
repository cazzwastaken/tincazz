import { Events, Listener } from '@sapphire/framework';
import type { Message } from 'discord.js';
import { answerMention, createAiChatDeps } from '../features/ai-chat/index.js';

export class AiChatListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AiChat', event: Events.MessageCreate });
  }

  public override async run(message: Message) {
    // No API key, no feature: every other path in the bot stays off the network.
    const deps = createAiChatDeps(this.container, message.client.user?.id);
    if (!deps) return;
    try {
      await answerMention(message, deps);
    } catch (error) {
      this.container.logger.error(
        `AI chat failed (${error instanceof Error ? error.name : 'error'})`,
      );
    }
  }
}
