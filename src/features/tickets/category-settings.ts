import type { ChatInputCommandInteraction, Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import type { TicketMode, TicketQuestionStyle } from '../../db/schema.js';
import { plainText, staffText } from '../moderation/staff-text.js';
import { fetchCaller } from '../roles/commands.js';
import { type ConfirmAction, confirmPrompt, holdConfirm } from '../ui/confirm.js';
import { cardReply } from '../ui/index.js';
import {
  type TicketChannelLike,
  ticketPanelChannelProblem,
  ticketParentProblem,
  unmentionableStaffRoles,
} from './checks.js';
import {
  countOf,
  done,
  logTicketChange,
  manageTickets,
  noCategory,
  noPanel,
  panelSyncText,
  parseTicketEmoji,
  refuse,
  type TicketCommandDeps,
  ticketChangeRefusal,
  ticketEmojiProblem,
  ticketStaffRoleProblem,
} from './command-kit.js';
import { ticketLimits } from './config.js';
import { ticketModeText } from './log-text.js';
import { ticketPanelKey, ticketPanels } from './panel.js';
import {
  addTicketCategory,
  addTicketQuestion,
  addTicketStaffRole,
  type CategoryInput,
  getTicketCategory,
  getTicketPanel,
  removeTicketCategory,
  removeTicketQuestion,
  removeTicketStaffRole,
  type TicketCategory,
  type TicketPanel,
  ticketQuestionList,
  ticketStaffRoleIds,
  updateTicketCategory,
} from './store.js';

const parentNeedsChannels =
  'A parent category is only for channel tickets: add `mode:Channels` too, or leave it out.';

/** Why tickets of this type can't open as `mode` (in `parentId` for channels), or undefined. */
function placeProblem(
  guild: Guild,
  panel: TicketPanel,
  mode: TicketMode,
  parentId: string | null,
): string | undefined {
  const me = guild.members.me;
  if (!me) return "I couldn't read my own permissions here. Try again.";
  if (mode === 'thread') {
    const channel = guild.channels.cache.get(panel.channelId);
    if (!channel) return `I can't find the panel's channel <#${panel.channelId}>.`;
    return ticketPanelChannelProblem(channel as unknown as TicketChannelLike, me, true);
  }
  const parent = parentId ? guild.channels.cache.get(parentId) : undefined;
  if (parentId && !parent) return `I can't find the category <#${parentId}>.`;
  return ticketParentProblem(parent as unknown as TicketChannelLike | undefined, me);
}

/** A warning when the type pings staff roles its tickets can't ping, or ''. */
function pingWarning(
  guild: Guild,
  panel: Pick<TicketPanel, 'channelId'>,
  category: TicketCategory,
  roleIds: readonly string[],
): string {
  const me = guild.members.me;
  if (!category.pingStaff || !me) return '';
  const where = guild.channels.cache.get(
    category.mode === 'thread' ? panel.channelId : (category.parentId ?? ''),
  );
  const roles = roleIds.flatMap((id) => guild.roles.cache.get(id) ?? []);
  const unmentionable = unmentionableStaffRoles(roles, where?.permissionsFor(me) ?? me.permissions);
  return unmentionable.length > 0
    ? `\n⚠️ Nobody may mention ${unmentionable.map((id) => `<@&${id}>`).join(', ')}, so new tickets won't ping it. Allow it in the role's settings, or turn pings off with \`/tickets category edit ping:False\`.`
    : '';
}

/** The ticket type picked in the `category` option, if it still exists. */
function chosenCategory(db: Db, interaction: ChatInputCommandInteraction, guildId: string) {
  return getTicketCategory(db, guildId, interaction.options.getInteger('category', true));
}

async function refreshPanel(guildId: string, panelId: number, channelId: string) {
  return panelSyncText(await ticketPanels.ensure(ticketPanelKey(guildId, panelId)), channelId);
}

/** `/tickets category add panel label staff-role [emoji] [description] [mode] [parent] [welcome] [ping]` */
export async function categoryAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const panel = getTicketPanel(db, guild.id, interaction.options.getInteger('panel', true));
  if (!panel) return refuse(interaction, noPanel);
  const label = plainText(interaction.options.getString('label', true), ticketLimits.labelMax);
  if (!label) return refuse(interaction, 'Give the ticket type a label.');
  const roleId = interaction.options.getRole('staff-role', true).id;
  const roleProblem = ticketStaffRoleProblem(db, guild, guild.roles.cache.get(roleId));
  if (roleProblem) return refuse(interaction, roleProblem);
  const rawEmoji = interaction.options.getString('emoji');
  const emoji =
    rawEmoji === null
      ? null
      : parseTicketEmoji(rawEmoji, (id) => interaction.client.emojis.cache.has(id));
  if (emoji === undefined) return refuse(interaction, ticketEmojiProblem);
  const mode = (interaction.options.getString('mode') ?? 'thread') as TicketMode;
  const parentId = interaction.options.getChannel('parent')?.id ?? null;
  if (parentId && mode === 'thread') return refuse(interaction, parentNeedsChannels);
  const problem = placeProblem(guild, panel, mode, parentId);
  if (problem) return refuse(interaction, problem);
  const input: CategoryInput = {
    label,
    emoji,
    description:
      plainText(
        interaction.options.getString('description') ?? '',
        ticketLimits.categoryDescriptionMax,
      ) || null,
    mode,
    parentId,
    welcome:
      plainText(interaction.options.getString('welcome') ?? '', ticketLimits.welcomeMax) || null,
    pingStaff: interaction.options.getBoolean('ping') ?? true,
  };
  const category = db.transaction((tx) =>
    addTicketCategory(tx, guild.id, panel.id, input, roleId, Date.now()),
  );
  if (category === 'full') {
    return refuse(
      interaction,
      `**${staffText(panel.title)}** already offers ${ticketLimits.maxCategories} ticket types, the most a panel can.`,
    );
  }
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'category_added',
    label,
    mode,
    staffRoleId: roleId,
  });
  const synced = await refreshPanel(guild.id, panel.id, panel.channelId);
  return done(
    interaction,
    `Added **${staffText(label)}** to the panel **${staffText(panel.title)}**: these tickets open as ${ticketModeText[mode]}${parentId ? ` in <#${parentId}>` : ''}, handled by <@&${roleId}>. Ask questions first with \`/tickets question add\`.${synced}${pingWarning(guild, panel, category, [roleId])}`,
  );
}

/** `/tickets category edit category [label] [emoji] [description] [mode] [parent] [welcome] [ping] [clear]` */
export async function categoryEditCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const category = chosenCategory(db, interaction, guild.id);
  const panel = category && getTicketPanel(db, guild.id, category.panelId);
  if (!category || !panel) return refuse(interaction, noCategory);
  const patch: Partial<CategoryInput> = {};
  const label = interaction.options.getString('label');
  if (label !== null) {
    patch.label = plainText(label, ticketLimits.labelMax);
    if (!patch.label) return refuse(interaction, 'Give the ticket type a label.');
  }
  const rawEmoji = interaction.options.getString('emoji');
  if (rawEmoji !== null) {
    const emoji = parseTicketEmoji(rawEmoji, (id) => interaction.client.emojis.cache.has(id));
    if (emoji === undefined) return refuse(interaction, ticketEmojiProblem);
    patch.emoji = emoji;
  }
  const description = interaction.options.getString('description');
  if (description !== null) {
    patch.description = plainText(description, ticketLimits.categoryDescriptionMax) || null;
  }
  const welcome = interaction.options.getString('welcome');
  if (welcome !== null) patch.welcome = plainText(welcome, ticketLimits.welcomeMax) || null;
  const ping = interaction.options.getBoolean('ping');
  if (ping !== null) patch.pingStaff = ping;
  const mode = interaction.options.getString('mode') as TicketMode | null;
  if (mode !== null) patch.mode = mode;
  const parentId = interaction.options.getChannel('parent')?.id;
  if (parentId) patch.parentId = parentId;
  const clear = interaction.options.getString('clear');
  if (clear === 'emoji' || clear === 'description' || clear === 'welcome') patch[clear] = null;
  if (clear === 'parent') patch.parentId = null;
  if (Object.keys(patch).length === 0) {
    return refuse(interaction, 'Tell me what to change, or what to `clear`.');
  }
  const nextMode = patch.mode ?? category.mode;
  if (nextMode === 'thread') {
    if (parentId) return refuse(interaction, parentNeedsChannels);
    if (category.parentId) patch.parentId = null;
  }
  if (patch.mode !== undefined || patch.parentId) {
    const problem = placeProblem(guild, panel, nextMode, patch.parentId ?? category.parentId);
    if (problem) return refuse(interaction, problem);
  }
  const saved = updateTicketCategory(db, guild.id, category.id, patch, Date.now());
  if (!saved) return refuse(interaction, noCategory);
  logTicketChange(guild.id, interaction.user.id, { kind: 'category_edited', label: saved.label });
  const onPanel = patch.label !== undefined || 'emoji' in patch || 'description' in patch;
  const synced = onPanel ? await refreshPanel(guild.id, panel.id, panel.channelId) : '';
  const roleIds = ticketStaffRoleIds(db, guild.id, saved.id);
  return done(
    interaction,
    `Updated the ticket type **${staffText(saved.label)}**: tickets open as ${ticketModeText[saved.mode]}${saved.parentId ? ` in <#${saved.parentId}>` : ''}${saved.pingStaff ? '' : ' without a ping'}. Tickets already open keep how they were opened.${synced}${pingWarning(guild, panel, saved, roleIds)}`,
  );
}

/** A `/tickets category remove` waiting for Confirm. */
interface CategoryRemoveRequest {
  categoryId: number;
}

/** What the remove prompt says: the ticket type, and the questions and staff roles it loses. */
export function categoryRemovePromptLines(
  db: Db,
  category: TicketCategory,
  panel: TicketPanel | undefined,
): string[] {
  const questions = ticketQuestionList(db, category.guildId, category.id).length;
  const roles = ticketStaffRoleIds(db, category.guildId, category.id).length;
  return [
    `**Remove the ticket type ${staffText(category.label)}${panel ? ` from the panel ${staffText(panel.title)}` : ''}?**`,
    `Its ${countOf(questions, 'question')}, ${countOf(roles, 'staff role')}, welcome text and other settings go with it and can't be restored: you would add the type again.`,
    'Tickets already open stay open until someone closes them.',
  ];
}

/** Confirm on the prompt: the caller is checked again, then the type and its questions go. */
export const categoryRemoveConfirm: ConfirmAction<CategoryRemoveRequest> = {
  kind: 'category',
  async run(interaction, { categoryId }, db) {
    const { guild } = interaction;
    const refusal = await ticketChangeRefusal(db, guild, interaction.user.id);
    if (refusal) return { ok: false, text: refusal };
    const removed = removeTicketCategory(db, guild.id, categoryId);
    if (!removed) return { ok: false, text: noCategory };
    logTicketChange(guild.id, interaction.user.id, {
      kind: 'category_removed',
      label: removed.label,
    });
    const panel = getTicketPanel(db, guild.id, removed.panelId);
    const synced = panel ? await refreshPanel(guild.id, panel.id, panel.channelId) : '';
    return {
      ok: true,
      text: `Removed the ticket type **${staffText(removed.label)}** with its questions. Tickets already open stay open until someone closes them.${synced}`,
    };
  },
};

/** `/tickets category remove category`: asks first. Confirm removes it; open tickets stay open. */
export async function categoryRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const category = chosenCategory(db, interaction, guild.id);
  if (!category) return refuse(interaction, noCategory);
  const expiresAt = holdConfirm(categoryRemoveConfirm, interaction.id, {
    guildId: guild.id,
    actorId: interaction.user.id,
    data: { categoryId: category.id },
  });
  return interaction.editReply(
    cardReply(
      confirmPrompt('category', interaction.id, {
        lines: categoryRemovePromptLines(
          db,
          category,
          getTicketPanel(db, guild.id, category.panelId),
        ),
        label: 'Remove ticket type',
        expiresAt,
      }),
    ),
  );
}

/** `/tickets category role-add category role` */
export async function categoryRoleAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const category = chosenCategory(db, interaction, guild.id);
  const panel = category && getTicketPanel(db, guild.id, category.panelId);
  if (!category || !panel) return refuse(interaction, noCategory);
  const roleId = interaction.options.getRole('role', true).id;
  const roleProblem = ticketStaffRoleProblem(db, guild, guild.roles.cache.get(roleId));
  if (roleProblem) return refuse(interaction, roleProblem);
  const added = addTicketStaffRole(db, guild.id, category.id, roleId);
  if (added === 'exists') {
    return refuse(interaction, `<@&${roleId}> already handles **${staffText(category.label)}**.`);
  }
  if (added === 'full') {
    return refuse(
      interaction,
      `**${staffText(category.label)}** already has ${ticketLimits.maxStaffRoles} staff roles, the most it can.`,
    );
  }
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'staff_role_added',
    label: category.label,
    roleId,
  });
  return done(
    interaction,
    `<@&${roleId}> now handles **${staffText(category.label)}** tickets. Tickets already open don't let it in: add someone to one with \`/ticket add\`.${pingWarning(guild, panel, category, [roleId])}`,
  );
}

/** `/tickets category role-remove category role` */
export async function categoryRoleRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const category = chosenCategory(db, interaction, guild.id);
  if (!category) return refuse(interaction, noCategory);
  const roleId = interaction.options.getRole('role', true).id;
  if (!removeTicketStaffRole(db, guild.id, category.id, roleId)) {
    return refuse(interaction, `<@&${roleId}> doesn't handle **${staffText(category.label)}**.`);
  }
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'staff_role_removed',
    label: category.label,
    roleId,
  });
  const left = ticketStaffRoleIds(db, guild.id, category.id).length;
  return done(
    interaction,
    `<@&${roleId}> no longer handles new **${staffText(category.label)}** tickets.${left === 0 ? ' It has no staff role left, so only Manage Server members can handle it: add one with `/tickets category role-add`.' : ''}`,
  );
}

/** `/tickets question add category label [style] [required] [placeholder]` */
export async function questionAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const category = chosenCategory(db, interaction, guild.id);
  if (!category) return refuse(interaction, noCategory);
  const label = plainText(interaction.options.getString('label', true), ticketLimits.questionMax);
  if (!label) return refuse(interaction, 'Write the question.');
  const question = addTicketQuestion(db, guild.id, category.id, {
    label,
    placeholder:
      plainText(interaction.options.getString('placeholder') ?? '', ticketLimits.placeholderMax) ||
      null,
    style: (interaction.options.getString('style') ?? 'paragraph') as TicketQuestionStyle,
    required: interaction.options.getBoolean('required') ?? true,
  });
  if (question === 'full') {
    return refuse(
      interaction,
      `**${staffText(category.label)}** already asks ${ticketLimits.maxQuestions} questions, the most a form can hold.`,
    );
  }
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'question_added',
    label: category.label,
    question: label,
  });
  return done(
    interaction,
    `**${staffText(category.label)}** now asks question ${question.position}, **${staffText(label)}**, before a ticket opens.`,
  );
}

/** `/tickets question remove category number` */
export async function questionRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const category = chosenCategory(db, interaction, guild.id);
  if (!category) return refuse(interaction, noCategory);
  const number = interaction.options.getInteger('number', true);
  const removed = removeTicketQuestion(db, guild.id, category.id, number);
  if (!removed) {
    return refuse(
      interaction,
      `**${staffText(category.label)}** has no question ${number}: see them with \`/tickets question list\`.`,
    );
  }
  logTicketChange(guild.id, interaction.user.id, {
    kind: 'question_removed',
    label: category.label,
    question: removed.label,
  });
  return done(
    interaction,
    `**${staffText(category.label)}** no longer asks **${staffText(removed.label)}**.`,
  );
}

/** `/tickets question list category`: read-only. */
export async function questionListCommand(
  interaction: ChatInputCommandInteraction,
  { db }: TicketCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageTickets))) return;
  const category = chosenCategory(db, interaction, guild.id);
  if (!category) return refuse(interaction, noCategory);
  const questions = ticketQuestionList(db, guild.id, category.id);
  if (questions.length === 0) {
    return done(
      interaction,
      `**${staffText(category.label)}** opens without questions. Add some with \`/tickets question add\`.`,
    );
  }
  return done(
    interaction,
    [
      `**${staffText(category.label)}** asks:`,
      ...questions.map(
        (question) =>
          `${question.position}. ${staffText(question.label)} (${question.style === 'short' ? 'short' : 'long'}${question.required ? '' : ', optional'})`,
      ),
    ].join('\n'),
  );
}
