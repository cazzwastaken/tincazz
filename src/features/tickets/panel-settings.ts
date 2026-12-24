import type { ChatInputCommandInteraction, Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import type { TicketPanelStyle } from '../../db/schema.js';
import { plainText, staffText } from '../moderation/staff-text.js';
import { fetchCaller } from '../roles/commands.js';
import { type ConfirmAction, confirmPrompt, holdConfirm } from '../ui/confirm.js';
import { accents, cardReply, longCard } from '../ui/index.js';
import {
  type TicketChannelLike,
  ticketPanelChannelProblem,
  ticketPanelConflict,
} from './checks.js';
import {
  countOf,
  done,
  logTicketChange,
  manageTickets,
  noPanel,
  panelSyncText,
  refuse,
  type TicketCommandDeps,
  ticketChangeRefusal,
} from './command-kit.js';
import { ticketLimits } from './config.js';
import { ticketModeText } from './log-text.js';
import { deleteTicketPanelCard, ticketPanelKey, ticketPanels } from './panel.js';
import {
  createTicketPanel,
  deleteTicketPanel,
  getTicketPanel,
  type PanelInput,
  type TicketPanel,
  ticketCategoryList,
  ticketPanelList,
  ticketQuestionList,
  ticketSettings,
  ticketStaffRoleIds,
  updateTicketPanel,
} from './store.js';

/** Why the bot can't keep a panel in `channel`, or undefined; `threads`: it opens thread tickets. */
function panelChannelProblem(db: Db, guild: Guild, channel: TicketChannelLike, threads: boolean) {
  const me = guild.members.me;
  if (!me) return "I couldn't read my own permissions here. Try again.";
  return (
    ticketPanelConflict(db, guild.id, channel.id) ?? ticketPanelChannelProblem(channel, me, threads)
  );
}

/** `/tickets panel create channel title [description] [style]` */
export async function panelCreateCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const channel = interaction.options.getChannel('channel', true) as unknown as TicketChannelLike;
  const title = plainText(interaction.options.getString('title', true), ticketLimits.titleMax);
  if (!title) return refuse(interaction, 'Give the panel a title.');
  const problem = panelChannelProblem(db, guild, channel, false);
  if (problem) return refuse(interaction, problem);
  const input: PanelInput = {
    channelId: channel.id,
    title,
    description: plainText(
      interaction.options.getString('description') ?? '',
      ticketLimits.descriptionMax,
    ),
    style: (interaction.options.getString('style') ?? 'buttons') as TicketPanelStyle,
  };
  const panel = createTicketPanel(db, guild.id, interaction.user.id, input, Date.now());
  if (panel === 'full') {
    return refuse(
      interaction,
      `This server already has ${ticketLimits.maxPanels} ticket panels, the most it can have.`,
    );
  }
  if ((await ticketPanels.ensure(ticketPanelKey(guild.id, panel.id))) !== 'reposted') {
    deleteTicketPanel(db, guild.id, panel.id);
    return refuse(
      interaction,
      `I couldn't post the panel in <#${channel.id}>, so nothing changed. Check my permissions there.`,
    );
  }
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'panel_created',
    title,
    channelId: channel.id,
  });
  return done(
    interaction,
    `Posted the panel **${staffText(title)}** in <#${channel.id}>. Add what members can open tickets about with \`/tickets category add\`.`,
  );
}

/** `/tickets panel edit panel [title] [description] [style] [channel] [clear]` */
export async function panelEditCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const panel = getTicketPanel(db, guild.id, interaction.options.getInteger('panel', true));
  if (!panel) return refuse(interaction, noPanel);
  const patch: Partial<PanelInput> = {};
  const title = interaction.options.getString('title');
  if (title !== null) {
    patch.title = plainText(title, ticketLimits.titleMax);
    if (!patch.title) return refuse(interaction, 'Give the panel a title.');
  }
  const description = interaction.options.getString('description');
  if (description !== null) {
    patch.description = plainText(description, ticketLimits.descriptionMax);
  }
  if (interaction.options.getString('clear') === 'description') patch.description = '';
  const style = interaction.options.getString('style');
  if (style !== null) patch.style = style as TicketPanelStyle;
  const channel = interaction.options.getChannel('channel') as unknown as TicketChannelLike | null;
  const moveTo = channel !== null && channel.id !== panel.channelId ? channel : undefined;
  if (moveTo) {
    const threads = ticketCategoryList(db, guild.id, panel.id).some(
      (category) => category.mode === 'thread',
    );
    const problem = panelChannelProblem(db, guild, moveTo, threads);
    if (problem) return refuse(interaction, problem);
  } else if (Object.keys(patch).length === 0) {
    return refuse(interaction, 'Tell me what to change: a title, description, style or channel.');
  }
  const key = ticketPanelKey(guild.id, panel.id);
  const saved = updateTicketPanel(
    db,
    guild.id,
    panel.id,
    { ...patch, ...(moveTo ? { channelId: moveTo.id, messageId: null } : {}) },
    Date.now(),
  );
  if (!saved) return refuse(interaction, noPanel);
  const result = await ticketPanels.ensure(key);
  if (moveTo && result !== 'reposted') {
    const { channelId, messageId, title, description, style } = panel;
    updateTicketPanel(
      db,
      guild.id,
      panel.id,
      { channelId, messageId, title, description, style },
      Date.now(),
    );
    return refuse(
      interaction,
      `I couldn't post the panel in <#${moveTo.id}>, so it stays in <#${panel.channelId}> unchanged. Check my permissions there.`,
    );
  }
  if (moveTo && panel.messageId) void deleteTicketPanelCard(panel.channelId, panel.messageId);
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'panel_edited',
    title: saved.title,
    channelId: saved.channelId,
    ...(moveTo ? { previousChannelId: panel.channelId } : {}),
  });
  return done(
    interaction,
    moveTo
      ? `Moved the panel **${staffText(saved.title)}** to <#${saved.channelId}>. Tickets already open stay where they are.`
      : `Updated the panel **${staffText(saved.title)}**.${panelSyncText(result, saved.channelId)}`,
  );
}

/** A `/tickets panel delete` waiting for Confirm. */
interface PanelDeleteRequest {
  panelId: number;
}

/** What the delete prompt says: the panel, and the ticket types and questions that go with it. */
export function panelDeletePromptLines(db: Db, panel: TicketPanel): string[] {
  const categories = ticketCategoryList(db, panel.guildId, panel.id);
  const questions = categories.reduce(
    (sum, category) => sum + ticketQuestionList(db, panel.guildId, category.id).length,
    0,
  );
  const types =
    categories.length === 0
      ? 'It has no ticket types.'
      : `Its ${countOf(categories.length, 'ticket type')} (${categories.map((category) => `**${staffText(category.label)}**`).join(', ')}) ${categories.length === 1 ? 'goes' : 'go'} with it, with ${categories.length === 1 ? 'its' : 'their'} staff roles and ${countOf(questions, 'question')}.`;
  return [
    `**Delete the panel ${staffText(panel.title)} in <#${panel.channelId}>?**`,
    types,
    'Its card is deleted too, and none of it can be restored: you would set it up again. Tickets already open stay open until someone closes them.',
  ];
}

/** Confirm on the prompt: the caller is checked again, then the panel and its card go. */
export const panelDeleteConfirm: ConfirmAction<PanelDeleteRequest> = {
  kind: 'panel',
  async run(interaction, { panelId }, db) {
    const { guild } = interaction;
    const refusal = await ticketChangeRefusal(db, guild, interaction.user.id);
    if (refusal) return { ok: false, text: refusal };
    const panel = deleteTicketPanel(db, guild.id, panelId);
    if (!panel) return { ok: false, text: noPanel };
    if (panel.messageId) void deleteTicketPanelCard(panel.channelId, panel.messageId);
    logTicketChange(guild.id, interaction.user.id, {
      kind: 'panel_deleted',
      title: panel.title,
      channelId: panel.channelId,
    });
    return {
      ok: true,
      text: `Deleted the panel **${staffText(panel.title)}** in <#${panel.channelId}> with its ticket types. Tickets already open stay open until someone closes them.`,
    };
  },
};

/**
 * `/tickets panel delete panel`: asks first. Confirm deletes it; its ticket types go with it and
 * open tickets stay open.
 */
export async function panelDeleteCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const panel = getTicketPanel(db, guild.id, interaction.options.getInteger('panel', true));
  if (!panel) return refuse(interaction, noPanel);
  const expiresAt = holdConfirm(panelDeleteConfirm, interaction.id, {
    guildId: guild.id,
    actorId: interaction.user.id,
    data: { panelId: panel.id },
  });
  return interaction.editReply(
    cardReply(
      confirmPrompt('panel', interaction.id, {
        lines: panelDeletePromptLines(db, panel),
        label: 'Delete panel',
        expiresAt,
      }),
    ),
  );
}

/** One line per panel and per ticket type, for `/tickets panel list`. */
export function ticketPanelListText(db: Db, guildId: string): string {
  const panels = ticketPanelList(db, guildId);
  if (panels.length === 0) {
    return 'No ticket panels yet. Start with `/tickets setup`, or `/tickets panel create`.';
  }
  const lines: string[] = [];
  for (const panel of panels) {
    lines.push(
      `### ${staffText(panel.title)}\n<#${panel.channelId}> · ${panel.style === 'menu' ? 'menu' : 'buttons'}${panel.messageId ? '' : ' · ⚠️ not posted'}`,
    );
    const categories = ticketCategoryList(db, guildId, panel.id);
    if (categories.length === 0) lines.push('- No ticket types yet: `/tickets category add`.');
    for (const category of categories) {
      const roles = ticketStaffRoleIds(db, guildId, category.id);
      const questions = ticketQuestionList(db, guildId, category.id).length;
      lines.push(
        `- ${category.emoji ? `${category.emoji} ` : ''}**${staffText(category.label)}**: ${ticketModeText[category.mode]}${category.parentId ? ` in <#${category.parentId}>` : ''}, ${roles.length > 0 ? roles.map((id) => `<@&${id}>`).join(', ') : 'no staff role'}${questions > 0 ? `, ${questions} question${questions === 1 ? '' : 's'}` : ''}${category.pingStaff ? '' : ', no ping'}`,
      );
    }
  }
  const settings = ticketSettings(db, guildId);
  lines.push(
    `\nTranscripts: ${settings.transcriptChannelId ? `<#${settings.transcriptChannelId}>` : 'off'} · Open per member: ${settings.maxOpen} · Auto-close: ${settings.autoCloseHours ? `${settings.autoCloseHours} h` : 'off'}`,
  );
  return lines.join('\n');
}

/** `/tickets panel list`: read-only. */
export async function panelListCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  return interaction.editReply(
    cardReply(longCard(accents.brand, ticketPanelListText(db, guild.id))),
  );
}
