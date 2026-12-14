import {
  type ChatInputCommandDeniedPayload,
  type ContextMenuCommandDeniedPayload,
  container,
  Events,
  Listener,
  type MessageCommandDeniedPayload,
  type UserError,
} from '@sapphire/framework';
import { mentionLeftToAiChat } from '../features/ai-chat/index.js';
import { accents, card, cardReply, errorReply } from '../features/ui/index.js';

/** A precondition can opt out of the reply (for example when it already answered). */
function isSilent(error: UserError): boolean {
  return Reflect.get(Object(error.context), 'silent') === true;
}

function logReplyFailure(what: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  container.logger.warn(`Could not send the denial reply for ${what}: ${reason}`);
}

/** Replies to a denied application command, as a follow-up when it was already answered. */
async function replyDenied(
  error: UserError,
  interaction:
    | ChatInputCommandDeniedPayload['interaction']
    | ContextMenuCommandDeniedPayload['interaction'],
): Promise<void> {
  if (isSilent(error)) return;
  try {
    const reply = errorReply(error.message);
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply);
    } else {
      await interaction.reply(reply);
    }
  } catch (failure) {
    logReplyFailure(`interaction ${interaction.id}`, failure);
  }
}

/** Tells the user why a slash command was not run (cooldown, wrong channel type, ...). */
export class ChatInputCommandDeniedListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ChatInputCommandDeniedReply', event: Events.ChatInputCommandDenied });
  }

  public override async run(error: UserError, { interaction }: ChatInputCommandDeniedPayload) {
    await replyDenied(error, interaction);
  }
}

/** Tells the user why a context menu command was not run. */
export class ContextMenuCommandDeniedListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, {
      name: 'ContextMenuCommandDeniedReply',
      event: Events.ContextMenuCommandDenied,
    });
  }

  public override async run(error: UserError, { interaction }: ContextMenuCommandDeniedPayload) {
    await replyDenied(error, interaction);
  }
}

/** Tells the user why a prefix command was not run. */
export class MessageCommandDeniedListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'MessageCommandDeniedReply', event: Events.MessageCommandDenied });
  }

  public override async run(
    error: UserError,
    { message, command, context }: MessageCommandDeniedPayload,
  ) {
    if (isSilent(error)) return;
    // "@bot pet names?" is AI chat's question: an image command's cooldown must not answer it too.
    if (
      command?.category === 'image' &&
      mentionLeftToAiChat(container.aiChat, container.db, message, context?.prefix)
    ) {
      return;
    }
    try {
      // A prefix reply cannot be ephemeral, so the card is public.
      await message.reply(cardReply(card(accents.error, error.message)));
    } catch (failure) {
      logReplyFailure(`message ${message.id}`, failure);
    }
  }
}
