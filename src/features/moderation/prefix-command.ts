import {
  type ContainerBuilder,
  type Guild,
  type Message,
  MessageFlags,
  type MessageReplyOptions,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { moderationDurationHints, parseModerationDuration } from '../duration/index.js';
import { accents, card, cardReply, withoutActionRows } from '../ui/index.js';
import type { ChannelAction } from './channel-actions.js';
import { cachedChannelProblem, runChannelAction } from './channel-command.js';
import type { ChannelCommandAction } from './command-specs.js';
import { authorizeModerator, type MemberAction, moderatorProblem } from './member-authority.js';
import { runMemberAction } from './member-command.js';
import type { ModerationOptions } from './options.js';
import type { PrefixChannelArgs, PrefixMemberArgs } from './prefix-args.js';
import { skipPurgeMessage } from './purge-requests.js';

/** A card reply in the channel: Components V2, with no mentions. */
function channelCard(accent: number, text: string): MessageReplyOptions {
  return {
    ...cardReply(card(accent, text)),
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

/**
 * Refuses a sender without the action's permission before the command asks Discord anything:
 * unlike the slash form, anyone can send this, and anti-nuke waits behind the same requests. Reads
 * the member the message came with; an uncached one is fetched first. Whoever passes is still
 * checked on a fresh member when the action runs.
 */
export async function memberPrefixRefusal(
  message: Message,
  guild: Guild,
  action: MemberAction,
): Promise<MessageReplyOptions | undefined> {
  const problem = message.member
    ? moderatorProblem(message.member, action)
    : await authorizeModerator(guild, message.author.id, action);
  return typeof problem === 'string' ? channelCard(accents.brand, problem) : undefined;
}

/**
 * The channel a prefix command acts on: the one staff named, or the one they ran it in. A named
 * channel that cannot be found is refused (undefined), never swapped for the current one.
 */
async function targetChannel(message: Message, args: PrefixChannelArgs) {
  if (!args.channelId) return message.channelId;
  const channel = await message.guild?.channels.fetch(args.channelId).catch(() => null);
  return channel?.id;
}

/**
 * The `?` form of a member command: the same action, the same checks and the same case as the
 * slash command.
 *
 * The outcome of an action names the case, not the reason, so it can go in the channel as a card.
 * A case or a history page holds the reason and a note's text, so it never does: it goes to the
 * staff member's DMs, and the channel gets a short acknowledgment.
 */
export async function runMemberPrefix(
  message: Message,
  db: Db,
  action: MemberAction,
  options: ModerationOptions,
  args: PrefixMemberArgs,
) {
  const guild = message.guild;
  if (!guild) return message.reply(channelCard(accents.error, 'Run this command in a server.'));
  const body = await runMemberAction({
    db,
    guild,
    actorId: message.author.id,
    action,
    options,
    commandId: message.id,
    botId: () => message.client.user.id,
  });
  if (typeof body === 'string') {
    // A refusal or a receipt: it never carries the reason or a note's text.
    return message.reply(channelCard(accents.brand, body));
  }
  const sent = await sendPrivate(
    message,
    // The buttons page a private view, which only works in the server, so they are left out.
    body.components.map((container) => withoutActionRows(container.toJSON())),
  );
  if (!sent) {
    return message.reply(
      channelCard(accents.error, 'I could not DM you. Open it with the slash command instead.'),
    );
  }
  const what =
    action === 'case' && args.caseNumber !== undefined
      ? `Case #${args.caseNumber}`
      : action === 'history'
        ? 'The history'
        : 'It';
  return message.reply(
    channelCard(accents.brand, `${what} is in your DMs. Use the slash command to page through it.`),
  );
}

/** Sends the private view to the staff member who asked for it. */
async function sendPrivate(message: Message, containers: ContainerBuilder[]) {
  try {
    await message.author.send({
      components: containers,
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    return true;
  } catch {
    return false;
  }
}

/** The `?` form of a channel command: the same action, the same checks and the same case. */
export async function runChannelPrefix(
  message: Message,
  db: Db,
  action: ChannelCommandAction,
  args: PrefixChannelArgs,
) {
  const guild = message.guild;
  if (!guild) return message.reply(channelCard(accents.error, 'Run this command in a server.'));
  const parsed = channelActionOf(action, args);
  if (typeof parsed === 'string') {
    return message.reply(channelCard(accents.error, parsed));
  }
  // Before any request to Discord, like `memberPrefixRefusal`.
  const problem = cachedChannelProblem(db, guild, message, args.channelId, parsed.type);
  if (problem) return message.reply(channelCard(accents.brand, problem));
  const targetId = await targetChannel(message, args);
  if (!targetId) {
    return message.reply(channelCard(accents.error, 'I can’t find that channel in this server.'));
  }
  const result = await runChannelAction({
    db,
    guild,
    originId: message.channelId,
    targetId,
    actorId: message.author.id,
    action: parsed,
    options: {
      getUser: () => null,
      getString: (name) => (name === 'reason' ? (args.reason ?? null) : null),
      getInteger: () => null,
      getBoolean: () => null,
    },
    commandId: message.id,
    // The line and its prompt are posted in the channel too: neither is counted nor deleted.
    skipIds: [message.id],
  });
  if ('prompt' in result) {
    // The confirmation keeps its buttons, so the moderator can press them.
    const prompt = await message.reply({ ...result.prompt, allowedMentions: { parse: [] } });
    skipPurgeMessage(message.id, prompt.id);
    return prompt;
  }
  return message.reply(channelCard(accents.brand, result.content));
}

/** The channel action a prefix line asks for, or the refusal for bad input. */
function channelActionOf(
  action: ChannelCommandAction,
  args: PrefixChannelArgs,
): ChannelAction | string {
  switch (action) {
    case 'purge':
      return args.count === undefined
        ? 'Give how many messages to check: a number from 1 to 100.'
        : { type: 'purge', count: args.count, authorId: args.authorId };
    case 'slowmode': {
      const ms =
        args.duration === undefined ? null : parseModerationDuration(args.duration, 'slowmode');
      return ms === null
        ? moderationDurationHints.slowmode
        : { type: 'slowmode', seconds: ms / 1000 };
    }
    case 'lock':
      return { type: 'lock' };
    case 'unlock':
      return { type: 'unlock' };
  }
}
