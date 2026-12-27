import { container } from '@sapphire/framework';
import {
  ChannelType,
  ComponentType,
  DiscordAPIError,
  type Guild,
  type Message,
  type NewsChannel,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type TextChannel,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { correctedReasons } from '../moderation/case-edits.js';
import { getCase } from '../moderation/cases.js';
import { cardReply } from '../ui/index.js';
import { appealCard } from './cards.js';
import { appealsChannelProblem, appealUnban } from './checks.js';
import { appealLimits } from './config.js';
import { encodeAppealId } from './custom-ids.js';
import { type Appeal, getAppeal } from './store.js';

/** A cache miss, unknown access or an unrecognised channel is not evidence of deletion. */
export async function fetchCardChannel(
  guild: Guild,
  id: string,
): Promise<TextChannel | NewsChannel | 'missing' | 'unknown'> {
  try {
    const channel = await guild.channels.fetch(id, { force: true });
    if (
      channel?.guildId === guild.id &&
      (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)
    ) {
      return channel;
    }
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel) {
      return 'missing';
    }
  }
  return 'unknown';
}

/** Use current member, roles and channel overwrites; an unknown snapshot cannot prove absence. */
export async function freshCardPermissions(guild: Guild) {
  try {
    const [me, roles] = await Promise.all([
      guild.members.fetchMe({ force: true }),
      guild.roles.fetch(),
    ]);
    const everyone = roles.get(guild.id);
    return everyone ? { me, everyone } : undefined;
  } catch {
    return undefined;
  }
}

/** The user's username for the card, when Discord can tell. */
async function fetchUsername(guild: Guild, userId: string): Promise<string | undefined> {
  try {
    return (await guild.client.users.fetch(userId)).username;
  } catch {
    return undefined;
  }
}

/**
 * Shows the latest saved state of an appeal on its posted card, only while the channel is still
 * private. Never throws: the card is a view, the database holds the decision.
 */
export async function refreshAppealCard(db: Db, guild: Guild, appeal: Appeal): Promise<void> {
  if (!appeal.channelId || !appeal.messageId) return;
  try {
    const [channel, permissions, username] = await Promise.all([
      fetchCardChannel(guild, appeal.channelId),
      freshCardPermissions(guild),
      fetchUsername(guild, appeal.userId),
    ]);
    if (
      typeof channel === 'string' ||
      !permissions ||
      appealsChannelProblem(channel, permissions.me, permissions.everyone)
    )
      return;
    const current = getAppeal(db, appeal.guildId, appeal.caseId);
    if (
      !current ||
      current.messageId !== appeal.messageId ||
      current.channelId !== appeal.channelId
    ) {
      return;
    }
    const ban = getCase(db, appeal.guildId, appeal.caseId);
    if (!ban) return;
    const extras = {
      unban: appealUnban(db, current),
      username,
      correctedReason: correctedReasons(db, ban.guildId, [ban.id]).get(ban.id),
    };
    await channel.messages.edit(appeal.messageId, {
      ...cardReply(appealCard(current, ban, extras)),
      allowedMentions: { parse: [] },
    });
  } catch {
    container.logger.warn(`Could not update the appeal card of case ${appeal.caseId}`);
  }
}

async function readableChannel(guild: Guild, id: string) {
  const [channel, permissions] = await Promise.all([
    fetchCardChannel(guild, id),
    freshCardPermissions(guild),
  ]);
  if (typeof channel === 'string') return channel;
  if (!permissions) return 'unknown';
  const access = channel.permissionsFor(permissions.me);
  if (!access?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
    return 'unknown';
  }
  return { channel, botId: permissions.me.id };
}

function cardMatches(message: Message, botId: string, accept: string, deny: string): boolean {
  if (message.author.id !== botId || message.webhookId) return false;
  return message.components.some(
    (container) =>
      container.type === ComponentType.Container &&
      container.components.some((row) => {
        if (row.type !== ComponentType.ActionRow) return false;
        let accepted = false;
        let denied = false;
        for (const button of row.components) {
          if (button.type !== ComponentType.Button) continue;
          accepted ||= button.customId === accept;
          denied ||= button.customId === deny;
        }
        return accepted && denied;
      }),
  );
}

type HistoryCard = { messageId: string } | 'missing' | 'unknown' | 'incomplete' | 'legacy';

/** Find the original card, or prove it is absent before letting any replacement be posted. */
export async function findAppealCard(guild: Guild, appeal: Appeal): Promise<HistoryCard> {
  const { channelId, messageId, publishToken, publishAttemptAt } = appeal;
  if (!channelId) return 'legacy';
  // A refused replacement left the original text saved, but definitely no current card.
  if (messageId === null && publishToken === null) return 'missing';
  const source = await readableChannel(guild, channelId);
  if (typeof source === 'string') return source;
  const { channel, botId } = source;
  try {
    if (messageId !== null) {
      try {
        await channel.messages.fetch({ message: messageId, force: true, cache: false });
        return { messageId };
      } catch (error) {
        if (
          !(error instanceof DiscordAPIError) ||
          error.code !== RESTJSONErrorCodes.UnknownMessage
        ) {
          return 'unknown';
        }
      }
    } else {
      if (publishToken === null || publishAttemptAt === null) return 'legacy';
      const key = { guildId: appeal.guildId, caseId: appeal.caseId, publishToken };
      const accept = encodeAppealId({ ...key, kind: 'accept' });
      const deny = encodeAppealId({ ...key, kind: 'deny' });
      const lower = publishAttemptAt - appealLimits.historyClockSkewMs;
      let before: string | undefined;
      for (let page = 0; page < appealLimits.historyPages; page++) {
        const messages = await channel.messages.fetch({
          before,
          limit: appealLimits.historyPageSize,
          cache: false,
        });
        let oldest: Message | undefined;
        for (const message of messages.values()) {
          if (message.createdTimestamp >= lower && cardMatches(message, botId, accept, deny)) {
            return { messageId: message.id };
          }
          if (!oldest || BigInt(message.id) < BigInt(oldest.id)) oldest = message;
        }
        if (
          messages.size < appealLimits.historyPageSize ||
          (oldest && oldest.createdTimestamp < lower)
        )
          break;
        if (page + 1 === appealLimits.historyPages || !oldest || oldest.id === before)
          return 'incomplete';
        before = oldest.id;
      }
    }
  } catch (error) {
    return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel
      ? 'missing'
      : 'unknown';
  }
  // Without Read Message History Discord may return an empty page rather than an error.
  // Confirm permission after the negative result too, in case it changed during the scan.
  const current = await readableChannel(guild, channelId);
  return current === 'unknown' ? 'unknown' : 'missing';
}
