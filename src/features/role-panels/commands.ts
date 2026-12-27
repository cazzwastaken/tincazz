import { type ChatInputCommandInteraction, type Guild, PermissionFlagsBits } from 'discord.js';
import type { Db } from '../../db/index.js';
import type { RolePanelMode, RolePanelStyle } from '../../db/schema.js';
import { quarantineRefusal } from '../antinuke/store.js';
import type { GateChannelLike } from '../gate/checks.js';
import { logConfig } from '../logs/send.js';
import { plainText, staffText } from '../moderation/staff-text.js';
import type { Caller } from '../roles/checks.js';
import { callerOf, fetchCaller, manageRoles, type Requirement } from '../roles/commands.js';
import { done, panelSyncText, parseTicketEmoji, refuse } from '../tickets/command-kit.js';
import { type ConfirmAction, confirmPrompt, holdConfirm } from '../ui/confirm.js';
import { accents, cardReply, longCard } from '../ui/index.js';
import { rolePanelModeText } from './cards.js';
import { rolePanelChannelProblem, rolePanelGiveProblem } from './checks.js';
import { rolePanelLimits } from './config.js';
import { rolePanelDetailText, rolePanelListText } from './list-text.js';
import type { RolePanelChange } from './log-text.js';
import { deleteRolePanelCard, rolePanelCards, rolePanelKey } from './panel.js';
import {
  addRolePanelRole,
  createRolePanel,
  deleteRolePanel,
  getRolePanel,
  getRolePanelRole,
  type RolePanelInput,
  type RolePanelRole,
  removeRolePanelRole,
  rolePanelRoleList,
  undoRolePanelMove,
  updateRolePanel,
  updateRolePanelRole,
} from './store.js';

/**
 * The `/rolepanels` subcommands. Kept out of `commands/` so Sapphire does not load them. A change
 * needs Manage Server and Manage Roles of a freshly fetched member who isn't quarantined, and
 * whatever puts a role in front of members needs them to rank above that role.
 */

export interface RolePanelCommandDeps {
  db: Db;
}

export const rolePanelsNeedPermissions =
  'You need the Manage Server and Manage Roles permissions to use `/rolepanels`.';

const manageServer: Requirement = [PermissionFlagsBits.ManageGuild, rolePanelsNeedPermissions];

const noPanel = "That role panel doesn't exist: pick one from the list.";
const noRole = "That role isn't on a panel: pick one from the list.";
const emojiProblem = 'Give one emoji, such as 🎨, or a custom emoji from a server I am in.';

/** Defers, then reads the caller; answers and returns undefined when they may not change panels. */
async function changeCaller(
  interaction: ChatInputCommandInteraction,
  db: Db,
  guild: Guild,
): Promise<Caller | undefined> {
  const caller = await fetchCaller(interaction, guild, manageServer, manageRoles);
  if (!caller) return undefined;
  // After the fetch: a quarantine that started meanwhile counts.
  const quarantined = quarantineRefusal(db, guild.id, interaction.user.id);
  if (!quarantined) return caller;
  await refuse(interaction, quarantined);
  return undefined;
}

/** Why the caller may not offer these roles, or undefined; the owner may offer any. */
function rankProblem(
  guild: Guild,
  caller: Caller,
  roles: readonly Pick<RolePanelRole, 'roleId'>[],
): string | undefined {
  if (caller.isOwner) return undefined;
  const above = roles.find(({ roleId }) => {
    const role = guild.roles.cache.get(roleId);
    return role !== undefined && role.position >= caller.highest;
  });
  return above
    ? `<@&${above.roleId}> is at or above your highest role, so you can't offer it to members.`
    : undefined;
}

function logChange(guildId: string, actorId: string, change: RolePanelChange) {
  void logConfig(guildId, { type: 'role_panels_changed', actorId, change });
}

function emojiOption(interaction: ChatInputCommandInteraction): string | null | undefined {
  const raw = interaction.options.getString('emoji');
  return raw === null
    ? null
    : parseTicketEmoji(raw, (id) => interaction.client.emojis.cache.has(id));
}

/** `/rolepanels panel create channel title [description] [style] [mode]` */
export async function rolePanelCreateCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RolePanelCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await changeCaller(interaction, db, guild))) return;
  const { options } = interaction;
  const channel = options.getChannel('channel', true) as unknown as GateChannelLike;
  const title = plainText(options.getString('title', true), rolePanelLimits.titleMax);
  if (!title) return refuse(interaction, 'Give the panel a title.');
  const problem = rolePanelChannelProblem(db, guild, channel);
  if (problem) return refuse(interaction, problem);
  const mode = (options.getString('mode') ?? 'any') as RolePanelMode;
  const panel = createRolePanel(
    db,
    guild.id,
    {
      channelId: channel.id,
      title,
      description: plainText(
        options.getString('description') ?? '',
        rolePanelLimits.descriptionMax,
      ),
      style: (options.getString('style') ?? 'buttons') as RolePanelStyle,
      mode,
    },
    Date.now(),
  );
  if (panel === 'full') {
    return refuse(
      interaction,
      `This server already has ${rolePanelLimits.maxPanels} role panels, the most it can have.`,
    );
  }
  // Cut off by a restart from here on, the startup check posts it.
  await rolePanelCards.ensure(rolePanelKey(guild.id, panel.id));
  if (!getRolePanel(db, guild.id, panel.id)?.messageId) {
    deleteRolePanel(db, guild.id, panel.id);
    return refuse(
      interaction,
      `I couldn't post the panel in <#${channel.id}>, so nothing changed. Check my permissions there.`,
    );
  }
  logChange(guild.id, interaction.user.id, {
    kind: 'panel_created',
    title,
    channelId: channel.id,
    mode,
  });
  return done(
    interaction,
    `Posted the role panel **${staffText(title)}** in <#${channel.id}>: ${rolePanelModeText[mode]}. Add the roles members can pick with \`/rolepanels role add\`.`,
  );
}

/** `/rolepanels panel edit panel [title] [description] [style] [mode] [channel] [clear]` */
export async function rolePanelEditCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RolePanelCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const caller = await changeCaller(interaction, db, guild);
  if (!caller) return;
  const { options } = interaction;
  const panel = getRolePanel(db, guild.id, options.getInteger('panel', true));
  if (!panel) return refuse(interaction, noPanel);
  const rank = rankProblem(guild, caller, rolePanelRoleList(db, guild.id, panel.id));
  if (rank) return refuse(interaction, rank);
  const patch: Partial<RolePanelInput> = {};
  const title = options.getString('title');
  if (title !== null) {
    patch.title = plainText(title, rolePanelLimits.titleMax);
    if (!patch.title) return refuse(interaction, 'Give the panel a title.');
  }
  const description = options.getString('description');
  if (description !== null) {
    patch.description = plainText(description, rolePanelLimits.descriptionMax);
  }
  if (options.getString('clear') === 'description') patch.description = '';
  const style = options.getString('style');
  if (style !== null) patch.style = style as RolePanelStyle;
  const mode = options.getString('mode');
  if (mode !== null) patch.mode = mode as RolePanelMode;
  const channel = options.getChannel('channel') as unknown as GateChannelLike | null;
  const moveTo = channel !== null && channel.id !== panel.channelId ? channel : undefined;
  if (channel) {
    // Naming the channel it is in posts a missing panel again, so check that one too.
    const problem = rolePanelChannelProblem(db, guild, channel);
    if (problem) return refuse(interaction, problem);
  } else if (Object.keys(patch).length === 0 && panel.messageId) {
    return refuse(
      interaction,
      'Tell me what to change: a title, description, style, mode or channel.',
    );
  }
  const saved = updateRolePanel(
    db,
    guild.id,
    panel.id,
    { ...patch, ...(moveTo ? { channelId: moveTo.id, messageId: null } : {}) },
    Date.now(),
  );
  if (!saved) return refuse(interaction, noPanel);
  const synced = await rolePanelCards.ensure(rolePanelKey(guild.id, panel.id));
  if (moveTo) {
    // Another sync of this panel can have posted it first, so ask the row, not `synced`.
    const now = getRolePanel(db, guild.id, panel.id);
    if (now?.channelId !== moveTo.id || !now.messageId) {
      const undone = undoRolePanelMove(db, saved, panel, Date.now());
      return refuse(
        interaction,
        undone
          ? `I couldn't post the panel in <#${moveTo.id}>, so it stays in <#${panel.channelId}> unchanged. Check my permissions there.`
          : 'Someone else changed this panel at the same time. Check it with `/rolepanels panel list`.',
      );
    }
    // Presses on the old card are refused from here on, even when this delete fails.
    if (panel.messageId) void deleteRolePanelCard(panel.channelId, panel.messageId);
  }
  logChange(guild.id, interaction.user.id, {
    kind: 'panel_edited',
    title: saved.title,
    channelId: saved.channelId,
    ...(moveTo ? { previousChannelId: panel.channelId } : {}),
    ...(saved.mode !== panel.mode ? { mode: saved.mode } : {}),
  });
  const swaps =
    saved.mode === 'one' && panel.mode !== 'one'
      ? ' Members who already have several of its roles keep them until they pick again.'
      : '';
  return done(
    interaction,
    moveTo
      ? `Moved the role panel **${staffText(saved.title)}** to <#${saved.channelId}>.${swaps}`
      : `Updated the role panel **${staffText(saved.title)}**.${swaps}${panelSyncText(synced, saved.channelId)}`,
  );
}

/** Confirm on the delete prompt: the caller is checked again, then the panel and its card go. */
export const rolePanelDeleteConfirm: ConfirmAction<{ panelId: number }> = {
  kind: 'rolepanel',
  async run(interaction, { panelId }, db) {
    const { guild, user } = interaction;
    const caller = await callerOf(guild, user.id, manageServer, manageRoles);
    if (typeof caller === 'string') return { ok: false, text: caller };
    const quarantined = quarantineRefusal(db, guild.id, user.id);
    if (quarantined) return { ok: false, text: quarantined };
    const panel = deleteRolePanel(db, guild.id, panelId);
    if (!panel) return { ok: false, text: noPanel };
    if (panel.messageId) void deleteRolePanelCard(panel.channelId, panel.messageId);
    logChange(guild.id, user.id, {
      kind: 'panel_deleted',
      title: panel.title,
      channelId: panel.channelId,
    });
    return {
      ok: true,
      text: `Deleted the role panel **${staffText(panel.title)}** in <#${panel.channelId}>. Members keep the roles they picked.`,
    };
  },
};

/** `/rolepanels panel delete panel`: asks first. */
export async function rolePanelDeleteCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RolePanelCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await changeCaller(interaction, db, guild))) return;
  const panel = getRolePanel(db, guild.id, interaction.options.getInteger('panel', true));
  if (!panel) return refuse(interaction, noPanel);
  const count = rolePanelRoleList(db, guild.id, panel.id).length;
  const expiresAt = holdConfirm(rolePanelDeleteConfirm, interaction.id, {
    guildId: guild.id,
    actorId: interaction.user.id,
    data: { panelId: panel.id },
  });
  return interaction.editReply(
    cardReply(
      confirmPrompt('rolepanel', interaction.id, {
        lines: [
          `**Delete the role panel ${staffText(panel.title)} in <#${panel.channelId}>?**`,
          `Its card and its list of ${count} role${count === 1 ? '' : 's'} can't be restored: you would set it up again. The roles themselves stay, and members keep the ones they picked.`,
        ],
        label: 'Delete panel',
        expiresAt,
      }),
    ),
  );
}

/** `/rolepanels panel list [panel]`: read-only. */
export async function rolePanelListCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RolePanelCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageServer, manageRoles))) return;
  const panelId = interaction.options.getInteger('panel');
  const panel = panelId === null ? undefined : getRolePanel(db, guild.id, panelId);
  if (panelId !== null && !panel) return refuse(interaction, noPanel);
  const text = panel ? rolePanelDetailText(db, guild, panel) : rolePanelListText(db, guild);
  return interaction.editReply(cardReply(longCard(accents.brand, text)));
}

/** `/rolepanels role add panel role [label] [emoji]` */
export async function rolePanelRoleAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RolePanelCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const caller = await changeCaller(interaction, db, guild);
  if (!caller) return;
  const { options } = interaction;
  const panel = getRolePanel(db, guild.id, options.getInteger('panel', true));
  if (!panel) return refuse(interaction, noPanel);
  const roleId = options.getRole('role', true).id;
  const offered = getRolePanelRole(db, guild.id, roleId);
  if (offered) {
    const title = getRolePanel(db, guild.id, offered.panelId)?.title ?? '';
    return refuse(
      interaction,
      `<@&${roleId}> is already on the role panel **${staffText(title)}**, and a role can be on one panel only. Change it with \`/rolepanels role edit\`, or take it off with \`/rolepanels role remove\` first.`,
    );
  }
  const problem =
    rolePanelGiveProblem(db, guild, roleId) ?? rankProblem(guild, caller, [{ roleId }]);
  if (problem) return refuse(interaction, problem);
  const label = plainText(
    options.getString('label') ?? guild.roles.cache.get(roleId)?.name ?? '',
    rolePanelLimits.labelMax,
  );
  if (!label) return refuse(interaction, 'Give the role a `label` for its button or menu entry.');
  const emoji = emojiOption(interaction);
  if (emoji === undefined) return refuse(interaction, emojiProblem);
  const added = addRolePanelRole(db, {
    guildId: guild.id,
    panelId: panel.id,
    roleId,
    label,
    emoji,
  });
  if (added === 'full') {
    return refuse(
      interaction,
      `**${staffText(panel.title)}** already has ${rolePanelLimits.maxRoles} roles, the most it can. Add another panel for more.`,
    );
  }
  const synced = await rolePanelCards.ensure(rolePanelKey(guild.id, panel.id));
  logChange(guild.id, interaction.user.id, { kind: 'role_added', title: panel.title, roleId });
  return done(
    interaction,
    `Members can now give themselves <@&${roleId}> on **${staffText(panel.title)}** in <#${panel.channelId}>.${panelSyncText(synced, panel.channelId)}`,
  );
}

/** The panel entry a `role` option names (its value is the role's ID), with its panel. */
function chosenRole(db: Db, guildId: string, interaction: ChatInputCommandInteraction) {
  const role = getRolePanelRole(db, guildId, interaction.options.getString('role', true));
  const panel = role && getRolePanel(db, guildId, role.panelId);
  return role && panel ? { role, panel } : undefined;
}

/** `/rolepanels role edit role [label] [emoji] [clear]` */
export async function rolePanelRoleEditCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RolePanelCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const caller = await changeCaller(interaction, db, guild);
  if (!caller) return;
  const chosen = chosenRole(db, guild.id, interaction);
  if (!chosen) return refuse(interaction, noRole);
  const { panel, role } = chosen;
  const rank = rankProblem(guild, caller, [role]);
  if (rank) return refuse(interaction, rank);
  const patch: Partial<Pick<RolePanelRole, 'label' | 'emoji'>> = {};
  const label = interaction.options.getString('label');
  if (label !== null) {
    patch.label = plainText(label, rolePanelLimits.labelMax);
    if (!patch.label) return refuse(interaction, 'Give the role a label.');
  }
  const emoji = emojiOption(interaction);
  if (emoji === undefined) return refuse(interaction, emojiProblem);
  if (emoji !== null) patch.emoji = emoji;
  if (interaction.options.getString('clear') === 'emoji') patch.emoji = null;
  if (Object.keys(patch).length === 0) {
    return refuse(interaction, 'Tell me what to change: a label or an emoji.');
  }
  updateRolePanelRole(db, guild.id, role.roleId, patch);
  const synced = await rolePanelCards.ensure(rolePanelKey(guild.id, panel.id));
  logChange(guild.id, interaction.user.id, {
    kind: 'role_edited',
    title: panel.title,
    roleId: role.roleId,
  });
  return done(
    interaction,
    `Updated <@&${role.roleId}> on **${staffText(panel.title)}**.${panelSyncText(synced, panel.channelId)}`,
  );
}

/** `/rolepanels role remove role`: not asked about, since `role add` puts it back. */
export async function rolePanelRoleRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RolePanelCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await changeCaller(interaction, db, guild))) return;
  const chosen = chosenRole(db, guild.id, interaction);
  if (!chosen) return refuse(interaction, noRole);
  const { panel, role } = chosen;
  removeRolePanelRole(db, guild.id, role.roleId);
  const synced = await rolePanelCards.ensure(rolePanelKey(guild.id, panel.id));
  logChange(guild.id, interaction.user.id, {
    kind: 'role_removed',
    title: panel.title,
    roleId: role.roleId,
  });
  return done(
    interaction,
    `Took <@&${role.roleId}> off **${staffText(panel.title)}**. Members who have it keep it; \`/role remove-all\` takes it from everyone.${panelSyncText(synced, panel.channelId)}`,
  );
}
