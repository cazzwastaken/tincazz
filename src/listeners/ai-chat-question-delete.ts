import { Events, Listener } from '@sapphire/framework';
import type { Message, PartialMessage } from 'discord.js';
import { deleteAnswer, forgetDeletedQuestions } from '../features/ai-chat/index.js';

/** A deleted question takes its AI chat answer (and stored turn) with it. */
export class AiChatQuestionDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AiChatQuestionDelete', event: Events.MessageDelete });
  }

  public override async run(message: Message | PartialMessage) {
    if (!message.guildId) return;
    const { channels } = this.container.client;
    try {
      await forgetDeletedQuestions(this.container.db, message.guildId, [message.id], (c, a) =>
        deleteAnswer(channels, c, a),
      );
    } catch (error) {
      this.container.logger.error(
        `AI chat question delete failed (${error instanceof Error ? error.name : 'error'})`,
      );
    }
  }
}
