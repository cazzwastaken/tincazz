import {
  type ButtonInteraction,
  MessageFlags,
  PermissionFlagsBits,
  ThreadAutoArchiveDuration,
} from 'discord.js';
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
  // The asker cannot make the bot open a thread where they could not open one themselves.
  if (
    interaction.memberPermissions &&
    !interaction.memberPermissions.has(PermissionFlagsBits.CreatePublicThreads)
  ) {
    return interaction.reply(privately(menuReplies.noThreads));
  }

  const member = interaction.member as { displayName?: string | null } | null;
  const who =
    member?.displayName ?? interaction.user.displayName ?? interaction.user.username ?? 'someone';
  const name = Array.from(`AI chat with ${who}`).slice(0, maxThreadName).join('');
  // Starting a thread is a REST call that can wait on a rate limit: past Discord's 3 seconds an
  // undeferred button shows "This interaction failed" although the thread exists.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let thread: { id: string; send(options: unknown): Promise<unknown> };
  try {
    thread = await posted.startThread({
      name,
      autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
    });
  } catch {
    // A channel kind without threads (a voice channel's chat), or permissions that changed.
    return interaction.editReply({ content: menuReplies.noThreads });
  }
  await interaction
    .editReply({ content: menuReplies.threadOpened(thread.id) })
    .catch(() => undefined);
  await thread
    .send({ content: menuReplies.threadStart, allowedMentions: { parse: [] } })
    .catch(() => undefined);
}
