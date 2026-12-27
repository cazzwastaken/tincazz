import { container, InteractionHandler, type Option } from '@sapphire/framework';
import type { Interaction } from 'discord.js';
import { errorReply } from '../ui/index.js';

/** Commands built with `everywhere`: they work without the bot in the server. */
export const utilityCommands: readonly string[] = [
  'act',
  'avatar',
  'bubble',
  'caption',
  'effect',
  'pipe',
  'gif',
  'greentext',
  'meme',
  'motivate',
  'petpet',
  'hand',
  'quote',
  'ship',
  'triggered',
  'wanted',
  'jail',
  'rip',
  'watermark',
  'frame',
  'help',
  'ping',
  'privacy',
  'remind',
];

/** Interaction handlers that serve utilities, so they also answer without the bot in the server. */
export const utilityHandlers: readonly string[] = [
  'caption-modal',
  'help-components',
  'reminder-buttons',
  'reminder-modal',
];

/**
 * Handlers of a server feature that are used in a DM, where there is no server: the Appeal button
 * of a ban DM and its form. They do not extend `ServerInteractionHandler`; instead they ignore
 * every interaction from a server, read the server from the custom ID, check that the bot is still
 * there and that the presser is the one the button was sent to.
 */
export const dmHandlers: readonly string[] = ['appeal-open', 'appeal-form'];

export const addBotText =
  'This needs Tincazz in this server. Ask a server admin to add Tincazz (with its bot) to use it here.';

/**
 * True in a server whose guild the bot does not have: the app was installed there without the bot
 * (only `applications.commands`) or the bot was removed. Server data written there would never be
 * seen by the bot and would be deleted as a departed server's.
 */
export function botMissing(interaction: Pick<Interaction, 'guildId' | 'guild'>): boolean {
  return interaction.guildId !== null && interaction.guild === null;
}

/**
 * Base for the handlers of server features. A component or modal of theirs used in a server
 * without the bot gets a short private answer and is not run. Subclasses implement `parseServer`.
 */
export abstract class ServerInteractionHandler extends InteractionHandler {
  public override async parse(interaction: Interaction): Promise<Option<unknown>> {
    const parsed = await this.parseServer(interaction as never);
    if (parsed.isNone() || !botMissing(interaction)) return parsed;
    // Handlers only receive components and modals, which can always be answered.
    try {
      await (interaction as { reply(options: unknown): Promise<unknown> }).reply(
        errorReply(addBotText),
      );
    } catch (error) {
      container.logger.warn('Could not answer an interaction in a server without the bot', error);
    }
    return this.none();
  }

  public abstract parseServer(interaction: never): Option<unknown> | Promise<Option<unknown>>;
}
