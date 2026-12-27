import { container } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Guild } from 'discord.js';
import type { TicketMode } from '../../db/schema.js';
import { fetchCaller } from '../roles/commands.js';
import {
  type TicketChannelLike,
  ticketPanelChannelProblem,
  ticketPanelConflict,
  ticketParentProblem,
  unmentionableStaffRoles,
} from './checks.js';
import {
  done,
  logTicketChange,
  manageTickets,
  refuse,
  type TicketCommandDeps,
  ticketStaffRoleProblem,
} from './command-kit.js';
import { ticketLimits } from './config.js';
import { ticketModeText } from './log-text.js';
import { ticketPanelKey, ticketPanels } from './panel.js';
import {
  addTicketCategory,
  createTicketPanel,
  deleteTicketPanel,
  isTicketPanelChannel,
} from './store.js';

/** What `/tickets setup` posts: one panel with one ticket type. */
export const quickStartPanel = {
  title: 'Support',
  description: 'Need help from the staff? Open a ticket: only you and the staff will see it.',
  label: 'Open a ticket',
  emoji: '🎫',
} as const;

export interface QuickStartOptions {
  /** The text channel the panel is posted in (thread tickets open there too). */
  channelId: string;
  staffRoleId: string;
  mode: TicketMode;
}

export type QuickStartResult = { ok: true; panelId: number } | { ok: false; reason: string };

/**
 * Turns tickets on in one step: checks the channel, the bot's permissions and the role, saves a
 * "Support" panel with one "Open a ticket" type staffed by the role, posts it and logs the change.
 * Nothing is kept when the panel can't be posted. Never touches an interaction.
 */
export async function quickStartTickets(
  guild: Guild,
  actorId: string,
  options: QuickStartOptions,
  now: number,
): Promise<QuickStartResult> {
  const { db } = container;
  const me = guild.members.me;
  if (!me) return { ok: false, reason: "I couldn't read my own permissions here. Try again." };
  const channel = guild.channels.cache.get(options.channelId);
  if (!channel) return { ok: false, reason: "I can't find that channel." };
  const problem =
    ticketPanelConflict(db, guild.id, channel.id) ??
    ticketPanelChannelProblem(
      channel as unknown as TicketChannelLike,
      me,
      options.mode === 'thread',
    ) ??
    (options.mode === 'channel' ? ticketParentProblem(undefined, me) : undefined) ??
    ticketStaffRoleProblem(db, guild, guild.roles.cache.get(options.staffRoleId));
  if (problem) return { ok: false, reason: problem };
  if (isTicketPanelChannel(db, guild.id, channel.id)) {
    return {
      ok: false,
      reason: `<#${channel.id}> already has a ticket panel: change it with \`/tickets panel edit\`, or add a ticket type with \`/tickets category add\`.`,
    };
  }
  const created = db.transaction((tx) => {
    const panel = createTicketPanel(
      tx,
      guild.id,
      actorId,
      {
        channelId: channel.id,
        title: quickStartPanel.title,
        description: quickStartPanel.description,
        style: 'buttons',
      },
      now,
    );
    if (panel === 'full') return panel;
    addTicketCategory(
      tx,
      guild.id,
      panel.id,
      {
        label: quickStartPanel.label,
        emoji: quickStartPanel.emoji,
        description: null,
        mode: options.mode,
        parentId: null,
        welcome: null,
        pingStaff: true,
      },
      options.staffRoleId,
      now,
    );
    return panel;
  });
  if (created === 'full') {
    return {
      ok: false,
      reason: `This server already has ${ticketLimits.maxPanels} ticket panels, the most it can have.`,
    };
  }
  const posted = await ticketPanels.ensure(ticketPanelKey(guild.id, created.id));
  if (posted !== 'reposted') {
    deleteTicketPanel(db, guild.id, created.id);
    return {
      ok: false,
      reason: `I couldn't post the panel in <#${channel.id}>, so nothing changed. Check my permissions there.`,
    };
  }
  logTicketChange(guild.id, actorId, {
    kind: 'setup',
    channelId: channel.id,
    staffRoleId: options.staffRoleId,
    mode: options.mode,
  });
  return { ok: true, panelId: created.id };
}

/** `/tickets setup channel staff-role [mode]` */
export async function ticketsSetupCommand(
  interaction: ChatInputCommandInteraction,
  _deps: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const channelId = interaction.options.getChannel('channel', true).id;
  const staffRoleId = interaction.options.getRole('staff-role', true).id;
  const mode = (interaction.options.getString('mode') ?? 'thread') as TicketMode;
  const result = await quickStartTickets(
    guild,
    interaction.user.id,
    { channelId, staffRoleId, mode },
    Date.now(),
  );
  if (!result.ok) return refuse(interaction, result.reason);
  const lines = [
    `Tickets are on. Members open them from the panel in <#${channelId}> as ${ticketModeText[mode]} that only they and <@&${staffRoleId}> see.`,
    '**Next, if you like:**',
    '- `/tickets config transcripts` keeps a transcript of every closed ticket in a staff-only channel.',
    '- `/tickets question add` asks members a few questions before their ticket opens.',
    '- `/tickets category add` offers more kinds of tickets on the panel; `/tickets panel edit` changes its text.',
    '- `/tickets config limit` and `/tickets config autoclose` set how many tickets a member may have open and when quiet ones close.',
  ];
  const me = guild.members.me;
  const role = guild.roles.cache.get(staffRoleId);
  const pingsFrom = mode === 'thread' ? guild.channels.cache.get(channelId) : undefined;
  const unpingable =
    me && role
      ? unmentionableStaffRoles([role], pingsFrom?.permissionsFor(me) ?? me.permissions)
      : [];
  if (unpingable.length > 0) {
    lines.push(
      `⚠️ Nobody may mention <@&${staffRoleId}>, so new tickets won't ping it. Allow it in the role's settings, or turn pings off with \`/tickets category edit\`.`,
    );
  }
  return done(interaction, lines.join('\n'));
}
