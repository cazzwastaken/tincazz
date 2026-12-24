import {
  Events,
  type InteractionHandlerParseError,
  type InteractionHandlerParseSome,
  Listener,
} from '@sapphire/framework';
import type { Interaction } from 'discord.js';
import { errorReply } from '../features/ui/index.js';
import { logPieceError, replyWithGenericError } from './interaction-errors.js';

/**
 * How long a component or modal waits for a handler before this file answers it. Discord shows
 * "This interaction failed" after 3 seconds without an acknowledgement, so it stays under that.
 */
export const unansweredAfterMs = 2000;

// Per interaction: a handler decoded its custom ID (and now owns the reply), or a `parse` threw.
const claimed = new WeakSet<Interaction>();
const failed = new WeakSet<Interaction>();

/** The text for a component no handler decodes, worded for what the user pressed. */
export function staleText(interaction: Interaction): string {
  const what = interaction.isModalSubmit()
    ? 'form'
    : interaction.isAnySelectMenu()
      ? 'menu'
      : 'button';
  return `This ${what} is from an older version of the bot and no longer works. Run the command again.`;
}

/**
 * Answers a button, select menu or modal that no handler took: the custom ID of a removed feature
 * or of an older format (handlers ignore IDs they cannot decode), which Discord would otherwise
 * show as "This interaction failed". It never touches an interaction a handler decoded, however
 * slow that handler is, nor one that was already answered (the bot-missing reply of
 * `ServerInteractionHandler` included), and it works the same in a server, a DM or a user-app
 * context: the reply is ephemeral and needs nothing but the interaction.
 */
export class UnansweredComponentListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'UnansweredComponentReply', event: Events.InteractionCreate });
  }

  public override async run(interaction: Interaction) {
    if (!(interaction.isMessageComponent() || interaction.isModalSubmit())) return;
    // Awaited, so a shutdown waits for it like any other listener run (`trackListeners`).
    await new Promise((resolve) => setTimeout(resolve, unansweredAfterMs));
    if (claimed.has(interaction) || interaction.replied || interaction.deferred) return;
    if (failed.has(interaction)) {
      await replyWithGenericError(interaction);
      return;
    }
    try {
      await interaction.reply(errorReply(staleText(interaction)));
    } catch {
      // Answered in the meantime (already acknowledged) or expired: nothing more to say.
    }
  }
}

/** Marks an interaction a handler decoded: that handler answers it. */
export class ClaimedComponentListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ClaimedComponent', event: Events.InteractionHandlerParseSome });
  }

  public override run(_option: unknown, { interaction }: InteractionHandlerParseSome) {
    claimed.add(interaction);
  }
}

/**
 * Logs a handler whose `parse` threw, with the server and interaction. The user is answered by
 * `UnansweredComponentListener`, and only when no other handler took the interaction: every
 * handler parses every component, so one broken `parse` must not add an error to each press.
 * Named after Sapphire's core listener, so this piece replaces it and the error is logged once.
 */
export class InteractionHandlerParseErrorListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, {
      name: 'CoreInteractionHandlerParseError',
      event: Events.InteractionHandlerParseError,
    });
  }

  public override run(error: unknown, { interaction, handler }: InteractionHandlerParseError) {
    failed.add(interaction);
    logPieceError(
      `Interaction handler "${handler.name}" could not parse an interaction ` +
        `(guild ${interaction.guildId ?? 'none'}, interaction ${interaction.id})`,
      error,
    );
  }
}
