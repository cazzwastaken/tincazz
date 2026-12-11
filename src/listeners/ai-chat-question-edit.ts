import { Events, Listener } from '@sapphire/framework';
import type { Message, PartialMessage } from 'discord.js';
import {
  answerEditedQuestion,
  createAiChatDeps,
  isAnsweredQuestion,
} from '../features/ai-chat/index.js';

/** A question fixed soon after it was asked is answered again, in place. */
export class AiChatQuestionEditListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AiChatQuestionEdit', event: Events.MessageUpdate });
  }

  public override async run(previous: Message | PartialMessage, current: Message | PartialMessage) {
    if (!current.guildId || current.author?.bot) return;
    const deps = createAiChatDeps(this.container, current.client.user?.id);
    // Most edits are not of a question: nothing is fetched for those.
    if (!deps || !isAnsweredQuestion(deps.db, current.id, current.guildId)) return;
    try {
      const message = current.partial ? await current.fetch() : current;
      await answerEditedQuestion(
        {
          message,
          previousContent: previous.partial ? null : previous.content,
          fetchAnswer: (answerId) => message.channel.messages.fetch(answerId),
        },
        deps,
      );
    } catch (error) {
      this.container.logger.error(
        `AI chat question edit failed (${error instanceof Error ? error.name : 'error'})`,
      );
    }
  }
}
