import {
  type CommandInteraction,
  type Message,
  type ModalSubmitInteraction,
  PermissionFlagsBits,
} from 'discord.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import type { Produced } from './discord-produce.js';

/** What a slash command answers when no image source was given. */
export const slashUsage = 'Give me an image: attach one, paste a link, or pick a user.';

/**
 * A prefix image command's failure: a card, since the plain text it used to reply with is not a
 * card any more. A prefix reply cannot be ephemeral, so the card is public.
 */
export function prefixImageError(text: string) {
  return cardReply(card(accents.error, text));
}

/** A prefix image command's usage: how to give it an image. */
export function prefixImageUsage(text: string) {
  return cardReply(card(accents.brand, text));
}

/**
 * A prefix image command's answer when it produced no image: the error as a card, or the usage
 * when nothing was given. The two answers must stay in step across the image commands.
 */
export function prefixImageFailure(result: { error: string | null }, usage: string) {
  return result.error ? prefixImageError(result.error) : prefixImageUsage(usage);
}

/**
 * Whether the bot may attach files in the channel of a prefix message (fetches itself if uncached;
 * a failed fetch reads as no).
 */
export async function canAttachFiles(message: Message): Promise<boolean> {
  const me =
    message.guild?.members.me ?? (await message.guild?.members.fetchMe().catch(() => null));
  return Boolean(
    me &&
      message.guild &&
      message.channel.isSendable() &&
      'permissionsFor' in message.channel &&
      message.channel.permissionsFor(me)?.has(PermissionFlagsBits.AttachFiles),
  );
}

/**
 * Finishes a slash image command whose reply is already deferred (publicly): edits in the file, or
 * drops the public deferred reply and answers the error ephemerally. When `run` throws something
 * unexpected the deferred reply is dropped too (the first follow-up would otherwise replace the
 * public "thinking..." message and stay public) and the error is rethrown.
 */
export async function replyWithImage(
  interaction: CommandInteraction | ModalSubmitInteraction,
  run: () => Promise<Produced>,
  usage = slashUsage,
): Promise<void> {
  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (error) {
    await interaction.deleteReply().catch(() => undefined);
    throw error;
  }
  if ('file' in result) {
    await interaction.editReply({
      files: [result.file],
      ...(result.content === undefined ? {} : { content: result.content }),
    });
    return;
  }
  await interaction.deleteReply().catch(() => undefined);
  await interaction.followUp(errorReply(result.error ?? usage));
}

/** Shows "typing..." in the channel of a prefix image command while its image is made. */
export async function prefixTyping(message: Message): Promise<void> {
  if ('sendTyping' in message.channel) {
    await message.channel.sendTyping().catch(() => undefined);
  }
}
