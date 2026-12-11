import { Events, Listener } from '@sapphire/framework';
import type {
  GuildTextBasedChannel,
  Message,
  PartialMessage,
  ReadonlyCollection,
  Snowflake,
} from 'discord.js';
import { deleteAnswer, forgetDeletedQuestions } from '../features/ai-chat/index.js';

/** A purge of questions takes their AI chat answers with them. */
export class AiChatQuestionBulkDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AiChatQuestionBulkDelete', event: Events.MessageBulkDelete });
  }

  public override async run(
    messages: ReadonlyCollection<Snowflake, Message<true> | PartialMessage<true>>,
    channel: GuildTextBasedChannel,
  ) {
    const { channels } = this.container.client;
    try {
      await forgetDeletedQuestions(
        this.container.db,
        channel.guildId,
        [...messages.keys()],
        (c, a) => deleteAnswer(channels, c, a),
      );
    } catch (error) {
      this.container.logger.error(
        `AI chat question bulk delete failed (${error instanceof Error ? error.name : 'error'})`,
      );
    }
  }
}
