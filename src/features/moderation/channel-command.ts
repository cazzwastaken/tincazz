import {
  type BaseChannel,
  ChannelType,
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { moderationDurationHints, parseModerationDuration } from '../duration/index.js';
import {
  applyChannelAction,
  type ChannelAction,
  channelLimits,
  type ModerationChannel,
} from './channel-actions.js';

const busyChannels = new Set<string>();

function isModerationChannel(channel: BaseChannel | null): channel is ModerationChannel {
  return channel?.type === ChannelType.GuildText || channel?.type === ChannelType.GuildAnnouncement;
}

const authority = {
  purge: [PermissionFlagsBits.ManageMessages, 'Manage Messages'],
  slowmode: [PermissionFlagsBits.ManageChannels, 'Manage Channels'],
  lock: [PermissionFlagsBits.ManageRoles, 'Manage Roles'],
  unlock: [PermissionFlagsBits.ManageRoles, 'Manage Roles'],
} as const;

function parseAction(options: ChatInputCommandInteraction['options']): ChannelAction | string {
  const type = options.getSubcommand();
  switch (type) {
    case 'purge': {
      const count = options.getInteger('count', true);
      if (!Number.isInteger(count) || count < 1 || count > channelLimits.maxPurge) {
        return `Choose a count between 1 and ${channelLimits.maxPurge}.`;
      }
      if (options.getBoolean('confirm') !== true) return 'Set confirm to True to delete messages.';
      return { type, count, authorId: options.getUser('author')?.id };
    }
    case 'slowmode': {
      const ms = parseModerationDuration(options.getString('duration', true), 'slowmode');
      if (ms === null) return moderationDurationHints.slowmode;
      return { type, seconds: ms / 1000 };
    }
    case 'lock':
    case 'unlock':
      return { type };
    default:
      return 'Choose purge, slowmode, lock or unlock.';
  }
}

async function freshContext(guild: Guild, actorId: string, originId: string, targetId: string) {
  const freshOrigin = guild.channels.fetch(originId, { force: true });
  const [actor, bot, origin, target] = await Promise.all([
    guild.members.fetch({ user: actorId, force: true }),
    guild.members.fetchMe({ force: true }),
    freshOrigin,
    targetId === originId ? freshOrigin : guild.channels.fetch(targetId, { force: true }),
    // Guild permission math uses the cached owner and role data. Refresh both before checking it.
    guild.fetch(),
  ]);
  return { actor, bot, origin, target };
}

export async function modChannelCommand(interaction: ChatInputCommandInteraction, db: Db) {
  if (!interaction.inCachedGuild() || !isModerationChannel(interaction.channel)) {
    return interaction.reply({
      content: 'Run this command in a server text or announcement channel.',
      flags: MessageFlags.Ephemeral,
    });
  }
  const action = parseAction(interaction.options);
  if (typeof action === 'string') {
    return interaction.reply({ content: action, flags: MessageFlags.Ephemeral });
  }

  const originId = interaction.channelId;
  const targetId = interaction.options.getChannel('channel')?.id ?? originId;
  const actorId = interaction.user.id;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (busyChannels.has(targetId)) {
    return interaction.editReply('Another moderation action is in progress in that channel.');
  }
  busyChannels.add(targetId);
  try {
    const context = await freshContext(interaction.guild, actorId, originId, targetId).catch(
      () => undefined,
    );
    if (!context) return interaction.editReply('I could not verify the channel and permissions.');
    const { actor, bot, origin, target } = context;
    if (!isModerationChannel(origin) || !isModerationChannel(target)) {
      return interaction.editReply('Pick a text or announcement channel in this server.');
    }
    if (action.type === 'slowmode' && target.type !== ChannelType.GuildText) {
      return interaction.editReply('Slowmode is only available in text channels.');
    }

    const [permission, label] = authority[action.type];
    if (actor.isCommunicationDisabled()) {
      return interaction.editReply('You cannot use moderation actions while timed out.');
    }
    const visibleAndManage = PermissionFlagsBits.ViewChannel | permission;
    if (originId !== targetId && !origin.permissionsFor(actor)?.has(visibleAndManage)) {
      return interaction.editReply(`You need View Channel and ${label} where you run the command.`);
    }
    const required =
      action.type === 'purge'
        ? visibleAndManage | PermissionFlagsBits.ReadMessageHistory
        : visibleAndManage;
    const names =
      action.type === 'purge'
        ? `View Channel, Read Message History and ${label}`
        : `View Channel and ${label}`;
    if (!target.permissionsFor(actor)?.has(required)) {
      return interaction.editReply(`You need ${names} in the target channel.`);
    }
    if (!target.permissionsFor(bot)?.has(required) || bot.isCommunicationDisabled()) {
      return interaction.editReply(`I need ${names} in the target channel.`);
    }

    return interaction.editReply(
      await applyChannelAction(db, target, action, {
        actorId,
        interactionId: interaction.id,
        reason: interaction.options.getString('reason')?.trim() || 'No reason provided.',
      }),
    );
  } finally {
    busyChannels.delete(targetId);
  }
}
