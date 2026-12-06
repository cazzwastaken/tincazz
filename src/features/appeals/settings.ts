import type { ChatInputCommandInteraction, Guild, GuildMember } from 'discord.js';
import type { Db } from '../../db/index.js';
import { gateChannelTaken, isGateChannel } from '../gate/store.js';
import { logConfig } from '../logs/send.js';
import { fetchCaller, manageServer } from '../roles/commands.js';
import { accents, card, cardReply } from '../ui/index.js';
import { type AppealsChannelLike, appealsChannelProblem } from './checks.js';
import { appealsChannelId, countOpenAppeals, setAppealsChannel } from './store.js';

/**
 * The `/settings appeals` subcommands. Kept out of `commands/` so Sapphire does not load them. Both
 * need Manage Server, read from a freshly fetched member.
 */

export interface AppealsCommandDeps {
  db: Db;
}

const done = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.brand, text)));
const refuse = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.error, text)));

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** `/settings appeals set channel` */
export async function appealsSetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: AppealsCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const picked = interaction.options.getChannel('channel', true);
  if (!(await fetchCaller(interaction, guild, manageServer))) return;
  if (isGateChannel(db, guild.id, picked.id)) {
    return refuse(interaction, gateChannelTaken(picked.id, 'the appeals channel'));
  }
  // The cached channel, with its current overwrites, rather than the option's snapshot.
  const channel = (guild.channels.cache.get(picked.id) ?? picked) as unknown as AppealsChannelLike;
  const problem = appealsChannelProblem(
    channel,
    guild.members.me as GuildMember,
    guild.roles.everyone,
  );
  if (problem) return refuse(interaction, problem);
  const current = appealsChannelId(db, guild.id);
  if (current === channel.id) {
    return refuse(interaction, `Appeals already go to <#${channel.id}>.`);
  }
  const now = Date.now();
  const previous = setAppealsChannel(db, guild.id, channel.id, now);
  void logConfig(
    guild.id,
    {
      type: 'appeals_set',
      actorId: interaction.user.id,
      channelId: channel.id,
      ...(previous ? { previousChannelId: previous } : {}),
    },
    now,
  );
  return done(
    interaction,
    [
      `Ban appeals are on: they are posted in <#${channel.id}>, where members with **Ban Members** accept or deny them.`,
      'Ban DMs are now sent by default and carry an **Appeal** button (staff can still pass `notify:false`). A banned user can appeal each ban once.',
      ...(previous ? [`Open appeals stay in <#${previous}> and can still be decided there.`] : []),
      '-# Keep the channel staff-only: appeals show ban reasons and what the banned user wrote.',
    ].join('\n'),
  );
}

/** `/settings appeals clear` */
export async function appealsClearCommand(
  interaction: ChatInputCommandInteraction,
  { db }: AppealsCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageServer))) return;
  const current = appealsChannelId(db, guild.id);
  if (!current) return refuse(interaction, 'Appeals are already off.');
  const now = Date.now();
  setAppealsChannel(db, guild.id, undefined, now);
  const open = countOpenAppeals(db, guild.id);
  void logConfig(
    guild.id,
    { type: 'appeals_cleared', actorId: interaction.user.id, channelId: current, open },
    now,
  );
  return done(
    interaction,
    [
      'Ban appeals are off: new ban DMs have no Appeal button, and existing buttons stop working.',
      ...(open > 0
        ? [`${plural(open, 'open appeal')} in <#${current}> can still be accepted or denied.`]
        : []),
    ].join('\n'),
  );
}
