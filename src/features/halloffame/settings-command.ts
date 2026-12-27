import {
  ActionRowBuilder,
  ChannelSelectMenuBuilder,
  type ChannelSelectMenuInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  type PermissionsBitField,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { gateChannelTaken, isGateChannel } from '../gate/store.js';
import { isHoneypotChannel } from '../honeypot/store.js';
import { logConfig } from '../logs/send.js';
import { rolePanelChannelTaken } from '../role-panels/store.js';
import type { SettingsDeps } from '../settings/deps.js';
import { deleteSyncedCard } from '../ui/card-sync.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { hallIntroCard } from './cards.js';
import { hallOfFame as config } from './config.js';
import { type AllowAction, encodeAllowSelectId } from './custom-ids.js';
import { forgetHallFailures } from './runner.js';
import {
  addHallAllowed,
  hallAllowedChannels,
  hallSettings,
  removeHallAllowed,
  setHallChannel,
  setHallThreshold,
} from './store.js';

/** What the handlers need from the bot, passed in by the command. */
/** The hall channel must be somewhere the bot can post cards. */
export const hallChannelTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;

/**
 * Channels that can hold messages and so be allowed. Threads are left out: a thread counts as its
 * parent, so allowing the parent (or its category) covers them.
 */
export const hallAllowChannelTypes = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
  ChannelType.GuildCategory,
] as const;

interface HallChannelLike {
  id: string;
  type: ChannelType;
  permissionsFor(me: GuildMember): Readonly<PermissionsBitField> | null;
}

type SendableHallChannel = HallChannelLike & { send(options: unknown): Promise<{ id: string }> };

const requiredPermissions = [
  ['View Channel', PermissionFlagsBits.ViewChannel],
  ['Send Messages', PermissionFlagsBits.SendMessages],
  ['Attach Files', PermissionFlagsBits.AttachFiles],
  ['Read Message History', PermissionFlagsBits.ReadMessageHistory],
] as const;

const joinList = (items: string[]) =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** Why the bot cannot run the Hall of Fame in this channel, or undefined when it can. */
export function hallChannelProblem(channel: HallChannelLike, me: GuildMember): string | undefined {
  if (!hallChannelTypes.some((type) => type === channel.type)) {
    return 'Pick a text or announcement channel.';
  }
  const permissions = channel.permissionsFor(me);
  const missing = requiredPermissions
    .filter(([, bit]) => !permissions?.has(bit))
    .map(([name]) => name);
  if (missing.length > 0) {
    return `I'm missing ${joinList(missing)} in <#${channel.id}>. The Hall of Fame needs View Channel, Send Messages, Attach Files and Read Message History there.`;
  }
  return undefined;
}

export const hallHoneypotTaken = (id: string) =>
  `<#${id}> is the honeypot channel, so it can't be the Hall of Fame channel.`;
export const hallIsHoneypot = (id: string) =>
  `<#${id}> is the honeypot channel: the Hall of Fame never posts from it, so it can't be allowed.`;
export const hallIsHall = (id: string) =>
  `<#${id}> is the Hall of Fame channel: the Hall of Fame never posts from it, so it can't be allowed.`;
export const hallRechecked = (id: string) =>
  `Rechecked <#${id}>: permissions are fine, posting resumes.`;
export const hallNotSet = "The Hall of Fame isn't set.";
export const hallThresholdUnchanged = (threshold: number) =>
  `The Hall of Fame threshold is already ${threshold} people.`;
export const hallThresholdRange = `The threshold must be a whole number from ${config.minThreshold} to ${config.maxThreshold}.`;

const notRetroactive =
  'This is not retroactive: it applies from the next reaction, and posts already in the hall stay. It counts different people, not reactions, and never the author or bots.';

const peopleLabel = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`;

const noHallYet =
  ' There is no Hall of Fame channel yet, so nothing is posted until you pick one with `/settings halloffame set`.';

/** Said after setting the hall channel while no channel is allowed. */
export const hallNoneAllowed =
  'No channel is allowed yet, so nothing is posted until you allow at least one channel or category with `/settings halloffame allow`.';

const keptFrozen = 'Its posts already in the hall stay but are no longer updated.';

/** The list shown after an allow change. */
function allowedSummary(ids: string[]): string {
  return ids.length === 0
    ? 'No channels are allowed: nothing is posted.'
    : `Allowed (${ids.length}/${config.maxAllowedChannels}): ${ids.map((id) => `<#${id}>`).join(', ')}.`;
}

/** The hint to add to a set reply when the allow list is empty. */
const noneAllowedHint = (db: Db, guildId: string) =>
  hallAllowedChannels(db, guildId).length === 0 ? ` ${hallNoneAllowed}` : '';

function validThreshold(value: number | null): value is number {
  return value !== null && Number.isInteger(value);
}

function inRange(value: number): boolean {
  return value >= config.minThreshold && value <= config.maxThreshold;
}

const ephemeral = (text: string) => cardReply(card(accents.brand, text), { ephemeral: true });

/** `/settings halloffame set channel [threshold]` */
export async function hallSetCommand(interaction: ChatInputCommandInteraction, deps: SettingsDeps) {
  const channel = interaction.options.getChannel('channel', true) as unknown as SendableHallChannel;
  const asked = interaction.options.getInteger('threshold');
  const guildId = interaction.guildId as string;
  const me = interaction.guild?.members.me as GuildMember;
  const { db } = deps;

  if (asked !== null && (!validThreshold(asked) || !inRange(asked))) {
    return interaction.reply(errorReply(hallThresholdRange));
  }
  if (isHoneypotChannel(db, guildId, channel.id)) {
    return interaction.reply(errorReply(hallHoneypotTaken(channel.id)));
  }
  if (isGateChannel(db, guildId, channel.id)) {
    return interaction.reply(errorReply(gateChannelTaken(channel.id, 'the Hall of Fame channel')));
  }
  const panel = rolePanelChannelTaken(db, guildId, channel.id, 'the Hall of Fame channel');
  if (panel) return interaction.reply(errorReply(panel));
  const current = hallSettings(db, guildId);
  const threshold = asked ?? current.threshold;

  if (current.channelId === channel.id) {
    // Staff run this again after fixing permissions: let the channel be tried right away.
    forgetHallFailures(channel.id);
    if (threshold === current.threshold) {
      // Nothing to change: this is the "I fixed the permissions" re-run, so check them again.
      const problem = hallChannelProblem(channel, me);
      if (problem) return interaction.reply(errorReply(problem));
      return interaction.reply(
        ephemeral(`${hallRechecked(channel.id)}${noneAllowedHint(db, guildId)}`),
      );
    }
    // Same channel: only the threshold differs, so there is nothing to post.
    return changeThreshold(interaction, deps, current.threshold, threshold);
  }

  const problem = hallChannelProblem(channel, me);
  if (problem) return interaction.reply(errorReply(problem));

  // The intro post can wait on a rate limit past the three seconds an interaction gets to answer.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let sent: { id: string };
  try {
    sent = await channel.send(cardReply(hallIntroCard(channel.id, threshold, interaction.user.id)));
  } catch (error) {
    deps.logger.warn(`Could not confirm the Hall of Fame channel ${channel.id}`, error);
    return interaction.editReply(
      cardReply(card(accents.error, `I couldn't post in <#${channel.id}>, so nothing changed.`)),
    );
  }

  const conflict = isGateChannel(db, guildId, channel.id)
    ? gateChannelTaken(channel.id, 'the Hall of Fame channel')
    : isHoneypotChannel(db, guildId, channel.id)
      ? hallHoneypotTaken(channel.id)
      : rolePanelChannelTaken(db, guildId, channel.id, 'the Hall of Fame channel');
  if (conflict) {
    void deleteSyncedCard(channel.id, sent.id, 'Hall of Fame intro');
    return interaction.editReply(cardReply(card(accents.error, conflict)));
  }

  const now = Date.now();
  const previous = db.transaction((tx) => {
    const before = setHallChannel(tx, guildId, channel.id, now);
    if (threshold !== before.threshold) setHallThreshold(tx, guildId, threshold, now);
    return before;
  });
  // A channel that failed before (missing permissions) may work now.
  forgetHallFailures(channel.id);

  void logConfig(
    guildId,
    {
      type: 'hall_set',
      actorId: interaction.user.id,
      fromChannelId: previous.channelId,
      toChannelId: channel.id,
      threshold,
    },
    now,
  );
  const moved = previous.channelId ? ` Posts already in <#${previous.channelId}> stay there.` : '';
  await interaction.editReply(
    cardReply(
      card(
        accents.brand,
        `Set the Hall of Fame to <#${channel.id}>: a message needs ${peopleLabel(threshold)} to be posted there.${moved}${noneAllowedHint(db, guildId)} ${notRetroactive}`,
      ),
    ),
  );
}

async function changeThreshold(
  interaction: ChatInputCommandInteraction,
  deps: SettingsDeps,
  from: number,
  to: number,
) {
  const guildId = interaction.guildId as string;
  const now = Date.now();
  const previous = setHallThreshold(deps.db, guildId, to, now);
  const hint = previous.channelId
    ? ''
    : ' There is no Hall of Fame channel yet, so nothing is posted until you pick one with `/settings halloffame set`.';
  void logConfig(guildId, { type: 'hall_threshold', actorId: interaction.user.id, from, to }, now);
  await interaction.reply(
    ephemeral(`The Hall of Fame threshold is now ${peopleLabel(to)}.${hint} ${notRetroactive}`),
  );
}

/** `/settings halloffame threshold count` */
export async function hallThresholdCommand(
  interaction: ChatInputCommandInteraction,
  deps: SettingsDeps,
) {
  const count = interaction.options.getInteger('count', true);
  if (!validThreshold(count) || !inRange(count)) {
    return interaction.reply(errorReply(hallThresholdRange));
  }
  const current = hallSettings(deps.db, interaction.guildId as string);
  if (current.threshold === count) {
    return interaction.reply(errorReply(hallThresholdUnchanged(count)));
  }
  return changeThreshold(interaction, deps, current.threshold, count);
}

/** `/settings halloffame clear` */
export async function hallClearCommand(
  interaction: ChatInputCommandInteraction,
  deps: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  if (!hallSettings(deps.db, guildId).channelId) {
    return interaction.reply(errorReply(hallNotSet));
  }
  const now = Date.now();
  const previous = setHallChannel(deps.db, guildId, null, now);
  void logConfig(
    guildId,
    {
      type: 'hall_cleared',
      actorId: interaction.user.id,
      fromChannelId: previous.channelId as string,
    },
    now,
  );
  await interaction.reply(
    ephemeral(
      `Cleared the Hall of Fame: nothing new is posted. Existing posts stay in <#${previous.channelId}>.`,
    ),
  );
}

/** The most channels Discord lets one select pick. */
const selectLimit = 25;

/** The private multi-channel select shown when `allow` or `disallow` is run without a channel. */
function allowPicker(interaction: ChatInputCommandInteraction, action: AllowAction, db: Db) {
  const verb = action === 'add' ? 'allow' : 'disallow';
  const picker = card(
    accents.brand,
    `Pick the channels or categories to ${verb} (up to ${selectLimit} at once). ${allowedSummary(hallAllowedChannels(db, interaction.guildId as string))}`,
  ).addActionRowComponents(
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId(encodeAllowSelectId(action, interaction.user.id))
        .setPlaceholder('Choose channels')
        .setChannelTypes(...hallAllowChannelTypes)
        .setMinValues(1)
        .setMaxValues(selectLimit),
    ),
  );
  return interaction.reply(cardReply(picker, { ephemeral: true }));
}

const mentions = (ids: string[]) => ids.map((id) => `<#${id}>`).join(', ');

/** Applies a pick from the allow select and replaces the select with what happened. */
export async function hallAllowSelect(
  interaction: ChannelSelectMenuInteraction,
  action: AllowAction,
  deps: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const { db } = deps;
  const now = Date.now();
  const hall = hallSettings(db, guildId).channelId;
  const done: string[] = [];
  const unchanged: string[] = [];
  const refused: string[] = [];
  const full: string[] = [];

  for (const id of interaction.values) {
    if (action === 'remove') {
      (removeHallAllowed(db, guildId, id) ? done : unchanged).push(id);
    } else if (id === hall || isHoneypotChannel(db, guildId, id)) {
      refused.push(id);
    } else {
      const result = addHallAllowed(db, guildId, id, now);
      if (result === 'added') done.push(id);
      else if (result === 'exists') unchanged.push(id);
      else full.push(id);
    }
  }

  const category = done.some(
    (id) => interaction.channels.get(id)?.type === ChannelType.GuildCategory,
  );
  const covers = category ? ' A category covers every channel in it and their threads.' : '';
  const lines =
    action === 'add'
      ? [
          done.length > 0 &&
            `Allowed ${mentions(done)}. Messages from them and their threads can be posted.${covers}${hall ? '' : noHallYet}`,
          unchanged.length > 0 && `Already allowed: ${mentions(unchanged)}.`,
          refused.length > 0 &&
            `Not added, the Hall of Fame never posts from the hall or honeypot channel: ${mentions(refused)}.`,
          full.length > 0 &&
            `Not added, the limit is ${config.maxAllowedChannels}: ${mentions(full)}.`,
        ]
      : [
          done.length > 0 &&
            `No longer allowed: ${mentions(done)}. Nothing new from them is posted; their posts already in the hall stay but are no longer updated.`,
          unchanged.length > 0 && `Weren't allowed: ${mentions(unchanged)}.`,
        ];
  lines.push(allowedSummary(hallAllowedChannels(db, guildId)));

  const type = action === 'add' ? 'hall_allowed_added' : 'hall_allowed_removed';
  for (const channelId of done) {
    void logConfig(guildId, { type, actorId: interaction.user.id, channelId }, now);
  }
  await interaction.update(cardReply(card(accents.brand, lines.filter(Boolean).join('\n'))));
}

/** `/settings halloffame allow [channel]` */
export async function hallAllowCommand(
  interaction: ChatInputCommandInteraction,
  deps: SettingsDeps,
) {
  const channel = interaction.options.getChannel('channel');
  const guildId = interaction.guildId as string;
  const { db } = deps;
  if (!channel) return allowPicker(interaction, 'add', db);

  const hall = hallSettings(db, guildId).channelId;
  if (hall === channel.id) {
    return interaction.reply(errorReply(hallIsHall(channel.id)));
  }
  if (isHoneypotChannel(db, guildId, channel.id)) {
    return interaction.reply(errorReply(hallIsHoneypot(channel.id)));
  }
  const now = Date.now();
  const result = addHallAllowed(db, guildId, channel.id, now);
  if (result === 'exists') {
    return interaction.reply(errorReply(`<#${channel.id}> is already allowed.`));
  }
  if (result === 'full') {
    return interaction.reply(
      errorReply(`You can allow at most ${config.maxAllowedChannels} channels.`),
    );
  }
  const covers =
    channel.type === ChannelType.GuildCategory
      ? ' It covers every channel in it and their threads.'
      : ' Its threads are covered too.';
  void logConfig(
    guildId,
    { type: 'hall_allowed_added', actorId: interaction.user.id, channelId: channel.id },
    now,
  );
  await interaction.reply(
    ephemeral(
      `<#${channel.id}> is allowed: its messages can be posted to the Hall of Fame.${covers}${hall ? '' : noHallYet} ${allowedSummary(hallAllowedChannels(db, guildId))}`,
    ),
  );
}

/** `/settings halloffame disallow [channel]` */
export async function hallDisallowCommand(
  interaction: ChatInputCommandInteraction,
  deps: SettingsDeps,
) {
  const channel = interaction.options.getChannel('channel');
  const guildId = interaction.guildId as string;
  if (!channel) return allowPicker(interaction, 'remove', deps.db);
  if (!removeHallAllowed(deps.db, guildId, channel.id)) {
    return interaction.reply(errorReply(`<#${channel.id}> isn't allowed.`));
  }
  void logConfig(
    guildId,
    { type: 'hall_allowed_removed', actorId: interaction.user.id, channelId: channel.id },
    Date.now(),
  );
  await interaction.reply(
    ephemeral(
      `<#${channel.id}> is no longer allowed: nothing new from it is posted. ${keptFrozen} ${allowedSummary(hallAllowedChannels(deps.db, guildId))}`,
    ),
  );
}
