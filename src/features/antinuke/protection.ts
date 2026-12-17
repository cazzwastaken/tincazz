import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type ContainerBuilder,
  type Guild,
  type GuildAuditLogsEntry,
  type GuildMember,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { logMod } from '../logs/send.js';
import { accents, longCard, serverName } from '../ui/index.js';
import { antinukeLimits, antinukeRestoreReason } from './config.js';
import { antinukeHealth } from './health.js';
import { namedRoles, type RoleRef } from './report.js';
import type { RestoreResult } from './restore.js';
import { antinukeSettings, heldBackRoleIds } from './store.js';

/** Discord can send several role updates for one reorder. Only hierarchy waits for it to settle. */
export const antinukeHierarchyDelayMs = 500;
const watchedPermissions = [
  [PermissionFlagsBits.ViewAuditLog, 'View Audit Log'],
  [PermissionFlagsBits.ManageRoles, 'Manage Roles'],
] as const;

interface BotAccess {
  permissions: (typeof watchedPermissions)[number][1][];
  ownRoles: Map<string, string>;
}

function botAccess(guild: Guild, bot: GuildMember): BotAccess {
  const permissions = bot.permissions;
  const ownRoles = new Map<string, string>();
  for (const role of bot.roles.cache.values()) {
    if (role.id !== guild.id) ownRoles.set(role.id, role.name);
  }
  return {
    permissions: watchedPermissions
      .filter(([flag]) => permissions.has(flag))
      .map(([, name]) => name),
    ownRoles,
  };
}

interface Snapshot {
  access: BotAccess;
  above: Set<string>;
  timer?: NodeJS.Timeout;
}

declare module '@sapphire/pieces' {
  interface Container {
    antinukeProtection?: Map<string, Snapshot>;
    antinukeRegrantsSeen?: Set<string>;
  }
}

/**
 * The owner's DM as a card: the title with the server, then the alert's lines. Long alerts are
 * split across displays within Discord's 4,000-character card limit.
 */
export function protectionOwnerCard(
  guild: Pick<Guild, 'id' | 'name'>,
  title: string,
  lines: string[],
): ContainerBuilder {
  const text = [`### ${title} in ${serverName(guild.name)} (\`${guild.id}\`)`, ...lines].join('\n');
  return longCard(accents.error, text);
}

async function dmOwner(guild: Guild, title: string, lines: string[]) {
  if (!guild.ownerId) {
    container.logger.warn(`Anti-nuke: no known owner to DM for ${guild.id}`);
    return;
  }
  try {
    // The guild member cannot be fetched once Discord has removed the bot from the server.
    await container.client.users.send(guild.ownerId, {
      components: [protectionOwnerCard(guild, title, lines)],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [], repliedUser: false },
    });
  } catch {
    container.logger.warn(`Anti-nuke: could not DM the owner of ${guild.id}`);
  }
}

function protectionAlert(guild: Guild, title: string, lines: string[]) {
  // Send immediately, not via the routine moderation event budget.
  void logMod(guild.id, { type: 'antinuke_protection', title, lines });
  void dmOwner(guild, title, lines);
}

/**
 * Tells the owner that someone lifted their own quarantine, since the quarantine's DM said they
 * were contained. The mod log gets its own card.
 */
export function alertSelfRestore(guild: Guild, userId: string, result: RestoreResult) {
  const given = result.added.map((id) => ({ id, name: guild.roles.cache.get(id)?.name ?? '' }));
  void dmOwner(guild, 'Anti-nuke: someone restored themselves', [
    `**Who:** <@${userId}> · \`${userId}\`, as the highest administrator.`,
    ...(given.length ? [`**Roles given back:** ${namedRoles(given)}.`] : []),
    result.kept
      ? 'It did not finish, so their quarantine stays open.'
      : 'Their staff actions through Tincazz work again.',
    "If you didn't expect this, their account may be compromised: kick or ban them now. Removing their roles is not enough while a quarantine is open, since they can restore themselves again.",
  ]);
}

export function clearAntinukeProtection(guildId: string) {
  const snapshots = container.antinukeProtection;
  clearTimeout(snapshots?.get(guildId)?.timer);
  snapshots?.delete(guildId);
}

/** Establishes a baseline, not a claim about what happened before it was available. */
export function seedAntinukeProtection(guild: Guild, bot?: GuildMember) {
  clearAntinukeProtection(guild.id);
  try {
    if (!guild.available || !antinukeSettings(container.db, guild.id).enabled) return;
    const member = bot ?? guild.members.me;
    if (!member) return;
    container.antinukeProtection ??= new Map();
    container.antinukeProtection.set(guild.id, {
      access: botAccess(guild, member),
      above: new Set(antinukeHealth(guild, member).above.map(({ id }) => id)),
    });
  } catch {
    container.logger.error(`Anti-nuke: could not start protection monitoring for ${guild.id}`);
  }
}

/** Called after discord.js updates its member or role cache. */
export function observeAntinukeProtection(guild: Guild, member?: GuildMember) {
  const snapshot = container.antinukeProtection?.get(guild.id);
  if (!snapshot || !guild.available) return;
  const bot = member ?? guild.members.me;
  if (!bot) return;
  const previous = snapshot.access;
  const access = botAccess(guild, bot);
  snapshot.access = access;
  const lostPermissions = previous.permissions.filter((name) => !access.permissions.includes(name));
  const lostRoles: RoleRef[] = [];
  for (const [id, name] of previous.ownRoles) {
    if (!access.ownRoles.has(id)) lostRoles.push({ id, name });
  }
  if (lostPermissions.length || lostRoles.length) {
    protectionAlert(guild, 'Anti-nuke: bot access reduced', [
      ...(lostPermissions.length
        ? [`**Effective permissions lost:** ${lostPermissions.join(', ')}.`]
        : []),
      'Check my roles and `/antinuke status` before relying on protection.',
      ...(lostRoles.length ? [`**My roles removed or deleted:** ${namedRoles(lostRoles)}.`] : []),
    ]);
  }

  if (snapshot.timer) return;
  snapshot.timer = setTimeout(() => {
    snapshot.timer = undefined;
    if (!guild.available) return;
    const current = guild.members.me;
    if (!current) return;
    const { above } = antinukeHealth(guild, current);
    const newlyAbove = above.filter(({ id }) => !snapshot.above.has(id));
    snapshot.above = new Set(above.map(({ id }) => id));
    if (newlyAbove.length) {
      protectionAlert(guild, 'Anti-nuke: role hierarchy worsened', [
        'Move my highest role above these moderator roles so I can quarantine their members.',
        `**Newly at or above mine:** ${namedRoles(newlyAbove)}.`,
      ]);
    }
  }, antinukeHierarchyDelayMs);
  snapshot.timer.unref();
}

/** Only a real GuildDelete, not Discord's unavailable/outage event. */
export function onAntinukeGuildDelete(guild: Guild) {
  clearAntinukeProtection(guild.id);
  try {
    if (!antinukeSettings(container.db, guild.id).enabled) return;
    const title = 'Anti-nuke: server access lost';
    container.logger.warn(`${title} (${guild.id})`);
    void dmOwner(guild, title, [
      'Discord reported that Tincazz was removed or the server was deleted. I can no longer protect it.',
    ]);
  } catch {
    container.logger.error(`Anti-nuke: could not check protection after leaving ${guild.id}`);
  }
}

type RoleAuditEntry = Pick<
  GuildAuditLogsEntry,
  'action' | 'changes' | 'executorId' | 'id' | 'reason' | 'targetId'
>;

/** Warns about actual, attributed regrants, without undoing them or mistaking restore for a regrant. */
export function onAntinukeRoleAudit(entry: RoleAuditEntry, guild: Guild) {
  if (entry.action !== AuditLogEvent.MemberRoleUpdate) return;
  const { changes, executorId, id, reason, targetId } = entry;
  if (!targetId || !executorId) return;
  const byTincazz = executorId === container.client.user?.id;
  if (byTincazz && reason === antinukeRestoreReason) return;
  const seen = container.antinukeRegrantsSeen;
  if (seen?.has(id)) return;
  const added = changes.find(({ key }) => key === '$add')?.new;
  if (!Array.isArray(added) || !added.length) return;
  try {
    const heldBack = heldBackRoleIds(container.db, guild.id, targetId);
    if (!heldBack.size) return;
    const roles: RoleRef[] = [];
    for (const item of added as unknown[]) {
      if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string') {
        continue;
      }
      if (!heldBack.delete(item.id)) continue;
      const name = 'name' in item && typeof item.name === 'string' ? item.name : '';
      roles.push({ id: item.id, name });
    }
    if (!roles.length) return;
    container.antinukeRegrantsSeen ??= new Set();
    const recent = container.antinukeRegrantsSeen;
    recent.add(id);
    if (recent.size > antinukeLimits.maxSeenRegrants) {
      const oldest = recent.values().next().value;
      if (oldest !== undefined) recent.delete(oldest);
    }
    protectionAlert(guild, 'Anti-nuke: quarantined roles given back', [
      `Discord's audit log says actor ${byTincazz ? 'Tincazz ' : ''}\`${executorId}\` added held-back roles to quarantined member \`${targetId}\`.`,
      'I did not remove the roles again. Check the member and the actor now.',
      `**Roles given back:** ${namedRoles(roles)}.`,
    ]);
  } catch {
    container.logger.error(`Anti-nuke: could not check for roles given back in ${guild.id}`);
  }
}
