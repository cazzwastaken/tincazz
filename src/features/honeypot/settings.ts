import {
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { type HoneypotRotation, honeypotRotations } from '../../db/schema.js';
import { logConfig } from '../logs/send.js';
import { accents, card, cardReply, discordTime, errorReply, markdownName } from '../ui/index.js';
import { honeypotNotSet } from './cards.js';
import { honeypotConfig } from './config.js';
import { channelNameMax, parseChannelName, pickHoneypotName, rotationEveryMs } from './names.js';
import { honeypotRenameProblem, type RenameableChannel, renameChannel } from './rename.js';
import {
  claimHoneypotRename,
  honeypot,
  honeypotNaming,
  releaseHoneypotRename,
  setHoneypotRotation,
  setHoneypotRotationBlocked,
} from './store.js';

/**
 * The `/settings honeypot rename` and `rotate` subcommands. Kept out of `commands/` so Sapphire
 * does not load them. `/settings` needs Manage Server; renaming a channel also needs the staff
 * member's own Manage Channels there, so the bot never renames for someone who couldn't.
 */

export interface HoneypotSettingsDeps {
  db: Db;
  now?: () => number;
  random?: () => number;
}

export const honeypotChannelGone = (id: string) =>
  `I can't find the honeypot channel <#${id}>. Set it again with \`/settings honeypot set\`.`;
export const honeypotStaffNeedsManageChannels = (id: string) =>
  `You need the Manage Channels permission in <#${id}> to rename it.`;
/** A channel name inside bold text: `markdownName`, so no run of `_` turns it italic. */
const channelText = (name: string) => markdownName(name, { maxGraphemes: channelNameMax });

export const honeypotAlreadyNamed = (name: string) =>
  `The honeypot is already called **#${channelText(name)}**.`;
export const honeypotRenameCooling = (renamedAt: number) =>
  `I last tried to rename the honeypot ${discordTime(renamedAt)}. Discord allows only a couple of renames per channel every 10 minutes, so try again ${discordTime(renamedAt + honeypotConfig.renameCooldownMs)}.`;
export const honeypotRenamed = (id: string, name: string) =>
  `Renamed the honeypot <#${id}> to **#${channelText(name)}**.`;
export const honeypotRenameLimited = (id: string) =>
  `Discord is limiting renames of <#${id}> right now (two per 10 minutes, renames by staff count too). Nothing changed; try again in a few minutes.`;
export const honeypotRenameRefused = (id: string) =>
  `Discord refused to rename <#${id}>. Check that I have View Channel and Manage Channels there.`;
export const honeypotRenameUnknown = (id: string) =>
  `Discord didn't confirm the rename of <#${id}>. Check the channel's name in a moment before trying again.`;
export const honeypotRotationUnchanged = (rotation: HoneypotRotation) =>
  rotation === 'off'
    ? "The honeypot's name doesn't rotate."
    : `The honeypot already gets a new name ${rotationWord(rotation)}.`;

const rotationWord = (rotation: Exclude<HoneypotRotation, 'off'>) =>
  rotation === 'daily' ? 'every day' : 'every week';

const done = (text: string) => cardReply(card(accents.brand, text), { ephemeral: true });
// After the deferred (private) reply: an edit keeps its flags.
const edited = (text: string) => cardReply(card(accents.brand, text));
const editedError = (text: string) => cardReply(card(accents.error, text));

interface Target {
  channel: RenameableChannel;
  me: GuildMember;
}

/** The honeypot channel, when staff and the bot may both rename it; otherwise replies why not. */
async function renameTarget(
  interaction: ChatInputCommandInteraction,
  db: Db,
): Promise<Target | undefined> {
  const guildId = interaction.guildId as string;
  const { channelId } = honeypot(db, guildId);
  if (channelId === undefined) {
    await interaction.reply(errorReply(honeypotNotSet));
    return undefined;
  }
  const channel = interaction.guild?.channels.cache.get(channelId) as unknown as
    | RenameableChannel
    | undefined;
  const me = interaction.guild?.members.me;
  if (!channel || !me) {
    await interaction.reply(errorReply(honeypotChannelGone(channelId)));
    return undefined;
  }
  if (
    !interaction.inCachedGuild() ||
    !channel.permissionsFor(interaction.member)?.has(PermissionFlagsBits.ManageChannels)
  ) {
    await interaction.reply(errorReply(honeypotStaffNeedsManageChannels(channelId)));
    return undefined;
  }
  const problem = honeypotRenameProblem(channel, me);
  if (problem !== undefined) {
    await interaction.reply(errorReply(problem));
    return undefined;
  }
  return { channel, me };
}

/** `/settings honeypot rename [name]`: a name from the list, or the one given. */
export async function honeypotRenameCommand(
  interaction: ChatInputCommandInteraction,
  { db, now = Date.now, random = Math.random }: HoneypotSettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const typed = interaction.options.getString('name');
  const parsed = typed === null ? undefined : parseChannelName(typed);
  if (parsed && !parsed.ok) return interaction.reply(errorReply(parsed.error));

  const target = await renameTarget(interaction, db);
  if (!target) return;
  const { channel } = target;
  const from = channel.name;
  const name = parsed?.ok ? parsed.name : pickHoneypotName(from, random);
  if (name === from) return interaction.reply(errorReply(honeypotAlreadyNamed(name)));

  const at = now();
  const claim = claimHoneypotRename(db, guildId, at, honeypotConfig.renameCooldownMs);
  if (!claim.claimed) {
    return interaction.reply(errorReply(honeypotRenameCooling(claim.renamedAt)));
  }
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } catch (error) {
    // No request went to Discord: a claim kept here would hold renames back for nothing.
    releaseHoneypotRename(db, guildId, at, claim.previous);
    throw error;
  }
  const result = await renameChannel(
    channel,
    name,
    `Honeypot: renamed with /settings by ${interaction.user.username}`,
  );
  const { outcome } = result;
  if (result.outcome === 'renamed' && result.name === from) {
    // Discord normalised the name back to the current one: nothing changed.
    releaseHoneypotRename(db, guildId, at, claim.previous);
    return interaction.editReply(editedError(honeypotAlreadyNamed(from)));
  }
  if (result.outcome === 'renamed') {
    // A rename that works ends a blocked rotation's episode, as a scheduled one does.
    setHoneypotRotationBlocked(db, guildId, false, at);
    void logConfig(
      guildId,
      {
        type: 'honeypot_renamed',
        actorId: interaction.user.id,
        channelId: channel.id,
        from,
        to: result.name,
      },
      at,
    );
    return interaction.editReply(edited(honeypotRenamed(channel.id, result.name)));
  }
  if (outcome === 'rate-limited' || outcome === 'refused') {
    // Discord changed nothing, so the next try isn't held back by the cooldown.
    releaseHoneypotRename(db, guildId, at, claim.previous);
  }
  if (outcome === 'rate-limited') {
    return interaction.editReply(editedError(honeypotRenameLimited(channel.id)));
  }
  return interaction.editReply(
    editedError(
      outcome === 'refused' ? honeypotRenameRefused(channel.id) : honeypotRenameUnknown(channel.id),
    ),
  );
}

/** What `/settings honeypot rotate` answers after a change. */
export function honeypotRotationReply(
  rotation: HoneypotRotation,
  renamedAt: number | undefined,
  now: number,
): string {
  if (rotation === 'off') return 'Stopped renaming the honeypot. It keeps its current name.';
  const next = renamedAt === undefined ? now : renamedAt + rotationEveryMs[rotation];
  const when = next <= now ? 'within the hour' : `around ${discordTime(next)}`;
  return `The honeypot now gets a new name from the list ${rotationWord(rotation)}, the next one ${when}. Members see the new name; the warning card stays the same.`;
}

/** `/settings honeypot rotate every`: off, daily or weekly renames from the list. */
export async function honeypotRotateCommand(
  interaction: ChatInputCommandInteraction,
  { db, now = Date.now }: HoneypotSettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const picked = interaction.options.getString('every', true);
  const rotation = honeypotRotations.find((value) => value === picked) ?? 'off';
  if (rotation !== 'off') {
    if (!(await renameTarget(interaction, db))) return;
  } else if (
    honeypot(db, guildId).channelId === undefined &&
    honeypotNaming(db, guildId).rotation === 'off'
  ) {
    return interaction.reply(errorReply(honeypotNotSet));
  }
  // Checked before writing: repeating the current value must not clear a blocked rotation's alert.
  if (honeypotNaming(db, guildId).rotation === rotation) {
    return interaction.reply(errorReply(honeypotRotationUnchanged(rotation)));
  }
  const at = now();
  const previous = setHoneypotRotation(db, guildId, rotation, at);
  void logConfig(
    guildId,
    { type: 'honeypot_rotation_set', actorId: interaction.user.id, from: previous, to: rotation },
    at,
  );
  return interaction.reply(
    done(honeypotRotationReply(rotation, honeypotNaming(db, guildId).renamedAt, at)),
  );
}
