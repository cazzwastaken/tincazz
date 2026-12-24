import { container } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Guild, GuildMember, Role } from 'discord.js';
import type { Db } from '../../db/index.js';
import type { GateAgeAction } from '../../db/schema.js';
import { logConfig } from '../logs/send.js';
import { fetchCaller, kickMembers, manageRoles, manageServer } from '../roles/commands.js';
import { alwaysRoleIds } from '../roles/store.js';
import { botFacts, type InvokerFacts, roleFacts } from '../settings/autorole.js';
import type { SettingsDeps } from '../settings/deps.js';
import { autoRoles } from '../settings/store.js';
import { accents, card, cardReply } from '../ui/index.js';
import { gateAgeText, gatePanelCard } from './cards.js';
import {
  gateChannelConflict,
  gateChannelProblem,
  gateOverwriteProblem,
  gateRoleProblem,
  roleOverwrites,
} from './checks.js';
import { gateLimits } from './config.js';
import { deleteGatePanel, gatePanel } from './panel.js';
import { clearJoinGate, joinGate, setGateAge, setJoinGate } from './store.js';

/**
 * The `/settings gate` subcommands. Kept out of `commands/` so Sapphire does not load them. Every
 * one needs Manage Server and Manage Roles server-wide, read from a freshly fetched member.
 */

const done = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.brand, text)));
const refuse = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.error, text)));

type SendableChannel = Parameters<typeof gateChannelProblem>[0] & {
  send(options: unknown): Promise<{ id: string }>;
};

declare module '@sapphire/pieces' {
  interface Container {
    postingGatePanels?: Map<string, { sends: number }>;
  }
}

function panelProblem(
  db: Db,
  guild: Guild,
  channel: SendableChannel,
  roleId: string,
  caller: InvokerFacts,
) {
  const conflict = gateChannelConflict(db, guild.id, channel.id);
  if (conflict) return conflict;
  const channelProblem = gateChannelProblem(channel, guild.members.me as GuildMember);
  if (channelProblem) return channelProblem;
  const role = guild.roles.cache.get(roleId);
  if (!role) return "That role isn't in this server anymore.";
  return (
    gateRoleProblem(db, roleFacts(role), botFacts(guild), caller) ??
    gateOverwriteProblem(roleId, roleOverwrites(guild.channels.cache.values(), roleId))
  );
}

/** What staff must still do themselves, said by `set` and repeated in `/settings show`. */
export function gateSetupNotes(db: Db, guildId: string, roleId: string): string[] {
  const notes = [
    `**Channel permissions are yours to set:** deny View Channel to \`@everyone\` in the channels behind the gate and allow it for <@&${roleId}>; keep the panel's channel visible to \`@everyone\`.`,
    `**Members already here** don't have <@&${roleId}> yet: give it with \`/role add-all\` (or \`/role add\` for one member) before you close the channels.`,
  ];
  const autoCount = autoRoles(db, guildId, 'member').length + alwaysRoleIds(db, guildId).length;
  if (autoCount > 0) {
    notes.push(
      `⚠️ Auto-roles and always-roles are still given on join, before anyone verifies. Make sure none of them opens the gated channels.`,
    );
  }
  return notes;
}

/** `/settings gate set channel role` */
export async function gateSetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const channel = interaction.options.getChannel('channel', true) as unknown as SendableChannel;
  const role = interaction.options.getRole('role', true) as Role;
  const caller = await fetchCaller(interaction, guild, manageServer, manageRoles);
  if (!caller) return;

  const problem = panelProblem(db, guild, channel, role.id, caller);
  if (problem) return refuse(interaction, problem);

  const current = joinGate(db, guild.id);
  if (current.channelId === channel.id && current.roleId === role.id) {
    const result = await gatePanel.ensure(guild.id);
    if (result === 'reposted')
      return done(interaction, `Posted the panel again in <#${channel.id}>.`);
    if (result === 'failed') {
      return refuse(interaction, `I couldn't check the panel in <#${channel.id}>. Try again.`);
    }
    return refuse(interaction, `The join gate already uses <#${channel.id}> and <@&${role.id}>.`);
  }

  // A successful set or clear invalidates older sends, even if the gate returns to the same state.
  container.postingGatePanels ??= new Map();
  const pending = container.postingGatePanels;
  const batch = pending.get(guild.id) ?? { sends: 0 };
  batch.sends++;
  pending.set(guild.id, batch);
  let superseded: boolean;
  let sent: { id: string };
  try {
    sent = await channel.send(cardReply(gatePanelCard(current)));
  } catch {
    return refuse(
      interaction,
      `I couldn't post the panel in <#${channel.id}>, so nothing changed.`,
    );
  } finally {
    superseded = pending.get(guild.id) !== batch;
    if (--batch.sends === 0 && !superseded) pending.delete(guild.id);
  }
  const latest = joinGate(db, guild.id);
  const finalProblem =
    panelProblem(db, guild, channel, role.id, caller) ??
    (superseded || latest.channelId !== current.channelId || latest.roleId !== current.roleId
      ? 'The join gate changed while I was posting the panel. Run `/settings gate set` again if needed.'
      : undefined);
  if (finalProblem) {
    void deleteGatePanel(channel.id, sent.id);
    return refuse(interaction, finalProblem);
  }
  const now = Date.now();
  const previous = setJoinGate(
    db,
    guild.id,
    { channelId: channel.id, roleId: role.id, messageId: sent.id },
    now,
  );
  pending.delete(guild.id);
  if (latest.minAgeDays !== current.minAgeDays || latest.ageAction !== current.ageAction) {
    gatePanel.scheduleRefresh(guild.id);
  }
  // After the write, so the delete listener sees a panel that is no longer stored.
  if (previous.channelId && previous.messageId) {
    void deleteGatePanel(previous.channelId, previous.messageId);
  }
  void logConfig(
    guild.id,
    {
      type: 'gate_set',
      actorId: interaction.user.id,
      channelId: channel.id,
      roleId: role.id,
      ...(previous.channelId
        ? { previous: { channelId: previous.channelId, roleId: previous.roleId } }
        : {}),
    },
    now,
  );
  return done(
    interaction,
    [
      `The join gate is on: the panel in <#${channel.id}> gives <@&${role.id}> to members who press **Verify**.`,
      ...gateSetupNotes(db, guild.id, role.id),
    ].join('\n'),
  );
}

/** `/settings gate age days action` */
export async function gateAgeCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const days = interaction.options.getInteger('days', true);
  const action = (interaction.options.getString('action') ?? 'kick') as GateAgeAction;
  // An age kick acts for staff, so it needs staff who could kick themselves.
  const kicks = days > 0 && action === 'kick';
  const required = kicks ? [manageServer, manageRoles, kickMembers] : [manageServer, manageRoles];
  if (!(await fetchCaller(interaction, guild, ...required))) return;
  if (days < 0 || days > gateLimits.maxAgeDays) {
    return refuse(interaction, `Pick between 0 (off) and ${gateLimits.maxAgeDays} days.`);
  }
  const current = joinGate(db, guild.id);
  const to = { minAgeDays: days, ageAction: days === 0 ? current.ageAction : action };
  if (to.minAgeDays === current.minAgeDays && to.ageAction === current.ageAction) {
    return refuse(interaction, `The age check is already: ${gateAgeText(current)}.`);
  }
  if (to.minAgeDays > 0 && to.ageAction === 'block' && !current.channelId) {
    return refuse(
      interaction,
      '`block` refuses young accounts at the Verify button, so set the gate first with `/settings gate set`, or use `action:kick`.',
    );
  }
  const now = Date.now();
  setGateAge(db, guild.id, to.minAgeDays, to.ageAction, now);
  // The panel says when it refuses young accounts.
  if (current.channelId) gatePanel.scheduleRefresh(guild.id);
  void logConfig(
    guild.id,
    {
      type: 'gate_age',
      actorId: interaction.user.id,
      from: { minAgeDays: current.minAgeDays, ageAction: current.ageAction },
      to,
    },
    now,
  );
  const extra =
    to.minAgeDays === 0
      ? ''
      : to.ageAction === 'kick'
        ? ' They get a DM first and can join again once old enough. I need **Kick Members**; members above my highest role are not kicked. Bursts are summarised in the mod log.'
        : ' They stay in the server without the role until their account is old enough.';
  return done(interaction, `Join gate age check: ${gateAgeText(to)}.${extra}`);
}

/** `/settings gate clear` */
export async function gateClearCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageServer, manageRoles))) return;
  const current = joinGate(db, guild.id);
  const cancelled = container.postingGatePanels?.delete(guild.id);
  if (!current.channelId && current.minAgeDays === 0) {
    if (cancelled) return done(interaction, 'Cancelled the pending join gate panel.');
    return refuse(interaction, "The join gate isn't set.");
  }
  const now = Date.now();
  const previous = clearJoinGate(db, guild.id, now);
  if (previous.channelId && previous.messageId) {
    void deleteGatePanel(previous.channelId, previous.messageId);
  }
  void logConfig(
    guild.id,
    {
      type: 'gate_cleared',
      actorId: interaction.user.id,
      channelId: previous.channelId,
      roleId: previous.roleId,
      minAgeDays: previous.minAgeDays,
    },
    now,
  );
  const role = previous.roleId
    ? ` Members keep <@&${previous.roleId}>: open the gated channels to \`@everyone\` again, or new members won't see them.`
    : '';
  return done(interaction, `The join gate is off.${role}`);
}
