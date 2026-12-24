import {
  type ChatInputCommandErrorPayload,
  type ContextMenuCommandErrorPayload,
  container,
  Events,
  type InteractionHandlerError,
  Listener,
  type MessageCommandErrorPayload,
  UserError,
} from '@sapphire/framework';
import type { ContextMenuCommandInteraction, Interaction } from 'discord.js';
import { errorReply, messageErrorReply } from '../features/ui/index.js';

const genericError = 'Something went wrong running that. It has been logged.';

/**
 * Tells the user a command failed. Sapphire's core listeners already log the error itself, so this
 * only replies; a failing reply (for example an expired token) is logged, never thrown.
 */
export async function replyWithGenericError(
  interaction: Interaction | ContextMenuCommandInteraction,
): Promise<void> {
  if (!interaction.isRepliable()) return;
  const reply = errorReply(genericError);
  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply);
    } else {
      await interaction.reply(reply);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    container.logger.warn(
      `Could not send the error reply for interaction ${interaction.id}: ${reason}`,
    );
  }
}

export class ChatInputCommandErrorListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ChatInputCommandErrorReply', event: Events.ChatInputCommandError });
  }

  public override async run(_error: Error, { interaction }: ChatInputCommandErrorPayload) {
    await replyWithGenericError(interaction);
  }
}

export class ContextMenuCommandErrorListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ContextMenuCommandErrorReply', event: Events.ContextMenuCommandError });
  }

  public override async run(_error: Error, { interaction }: ContextMenuCommandErrorPayload) {
    await replyWithGenericError(interaction);
  }
}

export class InteractionHandlerErrorListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'InteractionHandlerErrorReply', event: Events.InteractionHandlerError });
  }

  public override async run(_error: Error, { interaction }: InteractionHandlerError) {
    await replyWithGenericError(interaction);
  }
}

/**
 * Logs a failure Sapphire's core listener would log without saying where it happened: one line
 * with the piece and the IDs, never the message text. A `UserError` (a prefix argument that did
 * not parse) carries the text the user typed, so only its identifier is logged.
 */
export function logPieceError(what: string, error: unknown): void {
  if (error instanceof UserError) container.logger.error(`${what}: ${error.identifier}`);
  else container.logger.error(what, error);
}

/**
 * Tells the user a prefix command threw, with a public card (a prefix reply cannot be ephemeral).
 * Named after Sapphire's core listener, so this piece replaces it and the error is logged once.
 */
export class MessageCommandErrorListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'CoreMessageCommandError', event: Events.MessageCommandError });
  }

  public override async run(error: unknown, { message, command }: MessageCommandErrorPayload) {
    logPieceError(
      `Message command "${command.name}" failed (guild ${message.guildId ?? 'none'}, ` +
        `channel ${message.channelId}, message ${message.id})`,
      error,
    );
    try {
      await message.reply(messageErrorReply(genericError));
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : String(failure);
      container.logger.warn(`Could not send the error reply for message ${message.id}: ${reason}`);
    }
  }
}
