import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, Routes } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { end, tryBegin } from '../animation/busy.js';
import { isQuarantined } from '../antinuke/store.js';
import { gateRoleBlocked } from '../gate/kick.js';
import { joinGate } from '../gate/store.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { withModerationDispatch } from '../moderation/rest.js';
import { rolePanelGiveProblem, rolePanelTakeProblem } from './checks.js';
import { getRolePanel, type RolePanel, type RolePanelRole, rolePanelRoleList } from './store.js';

/** A member's press on a panel's button, or choice in its menu. */
export interface RolePanelPress {
  userId: string;
  /** The message pressed: only the panel's current card counts. */
  messageId: string;
  panelId: number;
  roleId: string;
}

export interface PressResult {
  /** Whether the member's roles are now as they asked. */
  ok: boolean;
  text: string;
}

const mention = (roleId: string) => `<@&${roleId}>`;

/** `A`, `A and B`, `A, B and C`. */
function mentions(roleIds: readonly string[]): string {
  const all = roleIds.map(mention);
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}

export const rolePanelReplies = {
  busy: "I'm still working on your last pick here. Try again in a moment.",
  panelGone: 'This role panel was deleted, so it gives no roles anymore.',
  oldCopy: (channelId: string) =>
    `This is an old copy of the panel. Use the current one in <#${channelId}>.`,
  notOffered: "This panel doesn't offer that role anymore.",
  noMember: "I couldn't find you in this server. Try again in a moment.",
  screening: "Finish the server's rules screening first, then pick again.",
  unverified: (channelId: string) => `Verify in <#${channelId}> first, then pick again.`,
  leaving: "I can't change your roles right now.",
  quarantined:
    "Anti-nuke holds your roles back, so a panel can't change them. An administrator has to restore you first.",
  cannotGive: (roleId: string, why: string) =>
    `I can't give you ${mention(roleId)} right now, so tell the server's staff: ${why}`,
  cannotTake: (roleId: string, why: string) =>
    `I can't take ${mention(roleId)} off you right now, so tell the server's staff: ${why}`,
  gave: (roleId: string) => `You now have ${mention(roleId)}.`,
  took: (roleId: string) => `You no longer have ${mention(roleId)}.`,
  swapped: (roleId: string, removed: readonly string[]) =>
    `You now have ${mention(roleId)} instead of ${mentions(removed)}.`,
  kept: (roleId: string, removed: readonly string[]) =>
    `This panel gives one role at a time: you keep ${mention(roleId)} and no longer have ${mentions(removed)}.`,
};

/** The panel and role a press asks for as they are now, or why it can't be served. */
function pressTarget(
  db: DbOrTx,
  guildId: string,
  press: RolePanelPress,
): { panel: RolePanel; roles: RolePanelRole[] } | string {
  const panel = getRolePanel(db, guildId, press.panelId);
  if (!panel) return rolePanelReplies.panelGone;
  // An old message may list roles taken off since, or belong to a deleted panel with this number.
  if (panel.messageId !== press.messageId) return rolePanelReplies.oldCopy(panel.channelId);
  const roles = rolePanelRoleList(db, guildId, panel.id);
  if (!roles.some(({ roleId }) => roleId === press.roleId)) return rolePanelReplies.notOffered;
  return { panel, roles };
}

/** Why this member can't use any panel right now, or undefined. */
function memberRefusal(db: DbOrTx, member: GuildMember): string | undefined {
  const { guild, id } = member;
  // Its rows say what to give back later, so nothing else changes this member's roles meanwhile.
  if (isQuarantined(db, guild.id, id)) return rolePanelReplies.quarantined;
  if (member.pending) return rolePanelReplies.screening;
  if (gateRoleBlocked(member)) return rolePanelReplies.leaving;
  const gate = joinGate(db, guild.id);
  if (gate.channelId && gate.roleId && !member.roles.cache.has(gate.roleId)) {
    return rolePanelReplies.unverified(gate.channelId);
  }
  return undefined;
}

type WriteResult =
  | 'done'
  /** Discord or a check refused it: the role is as it was. */
  | { refused: string }
  /** Discord never answered: the role may or may not have changed. */
  | 'unknown';

/**
 * One role on or off, as one request: never a list, which would replace all the member's roles
 * with cached ones. `problem` is asked again when the request leaves the queue, since a rate limit
 * can hold it while staff take the role off the panel or anti-nuke quarantines the member.
 */
async function writeRole(
  member: GuildMember,
  action: 'add' | 'remove',
  roleId: string,
  problem: () => string | undefined,
): Promise<WriteResult> {
  const route = Routes.guildMemberRole(member.guild.id, member.id, roleId);
  const method = action === 'add' ? 'PUT' : 'DELETE';
  const before = problem();
  if (before) return { refused: before };
  try {
    await withModerationDispatch(
      { allow: (url, sent) => sent === method && url.endsWith(route) && problem() === undefined },
      () => member.roles[action](roleId, 'Role panel'),
    );
    return 'done';
  } catch (error) {
    container.logger.warn(
      `Role panel: could not ${action} role ${roleId} in ${member.guild.id}`,
      error,
    );
    if (classifyDiscordError(error) !== 'refused') return 'unknown';
    return { refused: problem() ?? 'Discord refused it. My role may be too low.' };
  }
}

async function changeRoles(guild: Guild, press: RolePanelPress): Promise<PressResult> {
  const { db } = container;
  const { roleId } = press;
  const no = (text: string): PressResult => ({ ok: false, text });
  const yes = (text: string): PressResult => ({ ok: true, text });

  // Before the fetch: a dead button costs no request.
  const early = pressTarget(db, guild.id, press);
  if (typeof early === 'string') return no(early);
  // The cache may not have the member's last role change yet.
  const member = await guild.members
    .fetch({ user: press.userId, force: true })
    .catch(() => undefined);
  if (!member) return no(rolePanelReplies.noMember);
  const target = pressTarget(db, guild.id, press);
  if (typeof target === 'string') return no(target);

  const stillAllowed = () => {
    const now = pressTarget(db, guild.id, press);
    return typeof now === 'string' ? now : memberRefusal(db, member);
  };
  const giveProblem = (id: string) => {
    const why = rolePanelGiveProblem(db, guild, id);
    return why && rolePanelReplies.cannotGive(id, why);
  };
  const takeProblem = (id: string) => {
    const why = rolePanelTakeProblem(db, guild, press.userId, id);
    return why && rolePanelReplies.cannotTake(id, why);
  };

  const held = (id: string) => member.roles.cache.has(id);
  const holds = held(roleId);
  /** What an "only one" panel has to take off: more than one only if its mode or roles changed. */
  const others =
    target.panel.mode === 'one'
      ? target.roles.map((role) => role.roleId).filter((id) => id !== roleId && held(id))
      : [];
  const refusal = stillAllowed();
  if (refusal) return no(refusal);

  if (holds && others.length === 0) {
    const result = await writeRole(
      member,
      'remove',
      roleId,
      () => stillAllowed() ?? takeProblem(roleId),
    );
    if (result === 'done') return yes(rolePanelReplies.took(roleId));
    return no(
      result === 'unknown'
        ? `Discord didn't confirm taking ${mention(roleId)} off you. Check your roles before you pick again.`
        : result.refused,
    );
  }

  // Everything is checked before anything changes, so a refusal known now costs no role.
  const blocked =
    (holds ? undefined : giveProblem(roleId)) ?? others.map(takeProblem).find((text) => text);
  if (blocked) return no(blocked);

  // Off first, then on: a member never ends with two, and a cut-off swap is fixed by picking again.
  const removed: string[] = [];
  const soFar = () => (removed.length > 0 ? ` I already took ${mentions(removed)} off you.` : '');
  for (const other of others) {
    const result = await writeRole(
      member,
      'remove',
      other,
      () => stillAllowed() ?? (holds ? undefined : giveProblem(roleId)) ?? takeProblem(other),
    );
    if (result === 'done') {
      removed.push(other);
      continue;
    }
    const failed =
      result === 'unknown'
        ? `Discord didn't confirm taking ${mention(other)} off you, so I stopped there. Check your roles, then pick again.`
        : result.refused;
    return no(`${failed}${soFar()}`);
  }
  if (holds) return yes(rolePanelReplies.kept(roleId, removed));

  const given = await writeRole(member, 'add', roleId, () => stillAllowed() ?? giveProblem(roleId));
  if (given === 'done') {
    return yes(
      removed.length > 0
        ? rolePanelReplies.swapped(roleId, removed)
        : rolePanelReplies.gave(roleId),
    );
  }
  return no(
    `${
      given === 'unknown'
        ? `Discord didn't confirm giving you ${mention(roleId)}. Check your roles before you pick again.`
        : given.refused
    }${soFar()}`,
  );
}

/**
 * Serves one press: gives, takes or swaps the role and says what changed. A member's presses run
 * one at a time in a server, over every panel; one that comes meanwhile changes nothing. Never
 * throws for a refusal of Discord's.
 */
export async function pressRolePanel(guild: Guild, press: RolePanelPress): Promise<PressResult> {
  const key = `role-panel:${guild.id}:${press.userId}`;
  if (!tryBegin(key)) return { ok: false, text: rolePanelReplies.busy };
  try {
    return await changeRoles(guild, press);
  } finally {
    end(key);
  }
}
