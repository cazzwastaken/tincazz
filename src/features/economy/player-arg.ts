import type { Args } from '@sapphire/framework';
import type { Message, User } from 'discord.js';
import { messages } from '../imaging/errors.js';
import { botsHaveNoWallets } from './cards.js';

/**
 * Whose wallet or stats a prefix command is about: the user its argument names, or the caller when
 * there is none. Someone who cannot be found is an error, never the caller's own card.
 */
export async function playerArg(
  message: Message,
  args: Args,
): Promise<{ user: User } | { error: string }> {
  if (args.finished) return { user: message.author };
  const user = (await args.pickResult('user')).unwrapOr(null);
  if (!user) return { error: messages.userNotFound };
  return user.bot ? { error: botsHaveNoWallets } : { user };
}
