import { type ButtonInteraction, PermissionFlagsBits, ThreadAutoArchiveDuration } from 'discord.js';
import { menuReplies } from './config.js';
import { privately } from './edit.js';
import { getTurn } from './history.js';
import type { AiChatDeps } from './respond.js';

/** Characters of a thread name Discord takes. */
const maxThreadName = 100;

/**
 * The Thread button: opens a public thread on the answer, for the person who asked. The thread
 * shares the answer's ID, which is how a mention in it continues that conversation (`respond.ts`).
 * Its name is neutral (the asker's display name, never the question), and the bot says so in it.
 */
export async function openAnswerThread(
  interaction: ButtonInteraction,
  deps: AiChatDeps | undefined,
  now: number = Date.now(),
) {
  const { guildId, channel, message: posted } = interaction;
  if (!deps || !guildId || !channel) return interaction.reply(privately(menuReplies.unavailable));
  const turn = getTurn(deps.db, posted.id, { guildId, now });
  if (!turn) return interaction.reply(privately(menuReplies.expired));
  if (turn.userId !== interaction.user.id) {
    return interaction.reply(privately(menuReplies.notYours));
  }
  if (channel.isThread()) return interaction.reply(privately(menuReplies.alreadyThread));
  if (posted.thread)
    return interaction.reply(privately(menuReplies.threadExists(posted.thread.id)));

  const me = interaction.guild?.members.me;
  const permissions =
    me && 'permissionsFor' in channel ? channel.permissionsFor(me as never) : undefined;
  if (
    permissions &&
    !permissions.has([
      PermissionFlagsBits.CreatePublicThreads,
      PermissionFlagsBits.SendMessagesInThreads,
    ])
  ) {
    return interaction.reply(privately(menuReplies.noThreads));
  }

  const member = interaction.member as { displayName?: string | null } | null;
  const who =
    member?.displayName ?? interaction.user.displayName ?? interaction.user.username ?? 'someone';
  const name = Array.from(`AI chat with ${who}`).slice(0, maxThreadName).join('');
  let thread: { id: string; send(options: unknown): Promise<unknown> };
  try {
    thread = await posted.startThread({
      name,
      autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
    });
  } catch {
    // A channel kind without threads (a voice channel's chat), or permissions that changed.
    return interaction.reply(privately(menuReplies.noThreads));
  }
  await thread
    .send({ content: menuReplies.threadStart, allowedMentions: { parse: [] } })
    .catch(() => undefined);
  return interaction.reply(privately(menuReplies.threadOpened(thread.id)));
}
