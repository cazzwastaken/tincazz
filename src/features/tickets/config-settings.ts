import type { ChatInputCommandInteraction, Guild } from 'discord.js';
import { fetchCaller } from '../roles/commands.js';
import {
  type TicketChannelLike,
  ticketTranscriptChannelProblem,
  ticketTranscriptConflict,
} from './checks.js';
import {
  done,
  logTicketChange,
  manageTickets,
  refuse,
  type TicketCommandDeps,
} from './command-kit.js';
import { ticketLimits } from './config.js';
import {
  setTicketAutoClose,
  setTicketMaxOpen,
  setTicketTranscripts,
  ticketSettings,
} from './store.js';

/** `/tickets config transcripts [channel]`: no channel stops them. */
export async function ticketTranscriptsCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const channel = interaction.options.getChannel('channel');
  const current = ticketSettings(db, guild.id).transcriptChannelId;
  if (!channel) {
    if (!current) return refuse(interaction, 'Closed tickets already leave no transcript.');
    setTicketTranscripts(db, guild.id, undefined, Date.now());
    logTicketChange(guild.id, interaction.user.id, {
      kind: 'transcripts',
      previousChannelId: current,
    });
    return done(
      interaction,
      `Stopped posting transcripts in <#${current}>: closed tickets leave none now.`,
    );
  }
  const me = guild.members.me;
  if (!me) return refuse(interaction, "I couldn't read my own permissions here. Try again.");
  const problem =
    ticketTranscriptConflict(db, guild.id, channel.id) ??
    ticketTranscriptChannelProblem(
      channel as unknown as TicketChannelLike,
      me,
      guild.roles.everyone,
    );
  if (problem) return refuse(interaction, problem);
  if (current === channel.id) {
    return refuse(interaction, `Transcripts already go to <#${channel.id}>.`);
  }
  setTicketTranscripts(db, guild.id, channel.id, Date.now());
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'transcripts',
    channelId: channel.id,
    ...(current ? { previousChannelId: current } : {}),
  });
  return done(
    interaction,
    `Every closed ticket's transcript now goes to <#${channel.id}>, and the member who opened it gets a copy by DM.`,
  );
}

/** `/tickets config limit count` */
export async function ticketLimitCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const count = interaction.options.getInteger('count', true);
  if (count < 1 || count > ticketLimits.maxOpenPerMember) {
    return refuse(interaction, `Pick a number from 1 to ${ticketLimits.maxOpenPerMember}.`);
  }
  if (ticketSettings(db, guild.id).maxOpen === count) {
    return refuse(interaction, `Members may already have ${count} open at once.`);
  }
  setTicketMaxOpen(db, guild.id, count, Date.now());
  logTicketChange(guild.id, interaction.user.id, { kind: 'limit', maxOpen: count });
  return done(
    interaction,
    `Members may now have ${count} ticket${count === 1 ? '' : 's'} open at once.`,
  );
}

/** `/tickets config autoclose hours`: 0 turns it off. */
export async function ticketAutoCloseCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const hours = interaction.options.getInteger('hours', true);
  if (hours < 0 || hours > ticketLimits.maxAutoCloseHours) {
    return refuse(
      interaction,
      `Pick a number of hours from 0 (off) to ${ticketLimits.maxAutoCloseHours}.`,
    );
  }
  const current = ticketSettings(db, guild.id).autoCloseHours;
  if ((current ?? 0) === hours) {
    return refuse(
      interaction,
      hours === 0
        ? 'Quiet tickets already stay open.'
        : `Tickets already close after ${hours} quiet hours.`,
    );
  }
  setTicketAutoClose(db, guild.id, hours === 0 ? undefined : hours, Date.now());
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'autoclose',
    ...(hours > 0 ? { hours } : {}),
  });
  return done(
    interaction,
    hours === 0
      ? 'Quiet tickets stay open now until someone closes them.'
      : `An open ticket now closes after ${hours} hour${hours === 1 ? '' : 's'} without a message, with its transcript. Messages from bots don't count.`,
  );
}
