import { type ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { logConfig } from '../logs/index.js';
import { rolePanelRoleTaken } from '../role-panels/store.js';
import type { SettingsDeps } from '../settings/deps.js';
import { shopRoleTaken } from '../shop/role-store.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import {
  blockFromGiveaways,
  type GiveawayBlockKind,
  type GiveawaySettings,
  type GiveawaySettingsChange,
  giveawayBlockedIds,
  giveawayBlockLimits,
  giveawayPingRoleProblem,
  setGiveawaySettings,
  unblockFromGiveaways,
} from './settings.js';
import { removeMemberEntries, requestGiveawayCardRefresh } from './store.js';

/**
 * The `/settings giveaways` subcommands. Kept out of `commands/` so Sapphire does not load them;
 * the caller has checked Manage Server and the anti-nuke quarantine.
 */

interface RoleLike {
  id: string;
  managed: boolean;
  mentionable: boolean;
}

const done = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.reply(cardReply(card(accents.brand, text), { ephemeral: true }));

const log = (
  interaction: ChatInputCommandInteraction,
  change: GiveawaySettingsChange,
  now?: number,
) =>
  void logConfig(
    interaction.guildId as string,
    { type: 'giveaway_settings_changed', actorId: interaction.user.id, change },
    now,
  );

const target = (kind: GiveawayBlockKind, id: string) =>
  kind === 'user' ? `<@${id}>` : `<@&${id}>`;

/** Why a role can't be the giveaway manager role, or undefined when it can. */
function managerRoleProblem(db: DbOrTx, guildId: string, role: RoleLike): string | undefined {
  if (role.id === guildId) {
    return 'Pick a staff role, not @everyone: everyone could then host and end giveaways.';
  }
  if (role.managed) return `<@&${role.id}> belongs to a bot or integration. Pick a staff role.`;
  return shopRoleTaken(db, guildId, role.id, 'the giveaway manager role');
}

/** Why a role can't be the default giveaway ping, or undefined when it can. */
function pingRoleProblem(
  interaction: ChatInputCommandInteraction,
  role: RoleLike,
): string | undefined {
  if (role.id === interaction.guildId) {
    return 'Giveaways never ping @everyone. Pick a role members opt into.';
  }
  const mentionsEveryone =
    interaction.guild?.members.me?.permissions.has(PermissionFlagsBits.MentionEveryone) ?? false;
  const problem = giveawayPingRoleProblem(role, mentionsEveryone);
  return problem ? `I can't ping <@&${role.id}>: ${problem}, then try again.` : undefined;
}

/** `/settings giveaways set [manager-role] [ping-role] [dm-winners] [loyalty]` */
export async function giveawaysSetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const manager = interaction.options.getRole('manager-role') as RoleLike | null;
  const ping = interaction.options.getRole('ping-role') as RoleLike | null;
  const dmWinners = interaction.options.getBoolean('dm-winners');
  const loyalty = interaction.options.getBoolean('loyalty');
  if (!manager && !ping && dmWinners === null && loyalty === null) {
    return interaction.reply(
      errorReply('Pick at least one: `manager-role`, `ping-role`, `dm-winners` or `loyalty`.'),
    );
  }
  const problem =
    (manager
      ? (managerRoleProblem(db, guildId, manager) ??
        rolePanelRoleTaken(db, guildId, manager.id, 'the giveaway manager role'))
      : undefined) ?? (ping ? pingRoleProblem(interaction, ping) : undefined);
  if (problem) return interaction.reply(errorReply(problem));

  const now = Date.now();
  const change: Partial<GiveawaySettings> = {
    ...(manager ? { managerRoleId: manager.id } : {}),
    ...(ping ? { pingRoleId: ping.id } : {}),
    ...(dmWinners === null ? {} : { dmWinners }),
    ...(loyalty === null ? {} : { loyalty }),
  };
  const previous = setGiveawaySettings(db, guildId, change, now);
  const lines: string[] = [];
  if (manager && previous.managerRoleId !== manager.id) {
    log(
      interaction,
      { kind: 'manager_role', roleId: manager.id, previousRoleId: previous.managerRoleId },
      now,
    );
    lines.push(
      `Members with <@&${manager.id}> can host and manage giveaways without Manage Messages (they still need to see and post in the channel).`,
    );
  }
  if (ping && previous.pingRoleId !== ping.id) {
    log(
      interaction,
      { kind: 'ping_role', roleId: ping.id, previousRoleId: previous.pingRoleId },
      now,
    );
    lines.push(`New giveaways ping <@&${ping.id}> unless the host picks another role.`);
  }
  if (dmWinners !== null && previous.dmWinners !== dmWinners) {
    log(interaction, { kind: 'dm_winners', enabled: dmWinners }, now);
    lines.push(
      dmWinners
        ? 'Winners also get a DM (when their DMs are open).'
        : 'Winners no longer get a DM; the announcement still mentions them.',
    );
  }
  if (loyalty !== null && previous.loyalty !== loyalty) {
    log(interaction, { kind: 'loyalty', enabled: loyalty }, now);
    lines.push(
      `The loyalty bonus is ${loyalty ? 'on' : 'off'} by default for giveaways created from now on; a host can override it with \`loyalty\`.`,
    );
  }
  if (lines.length === 0) return interaction.reply(errorReply('Those are already the settings.'));
  return done(interaction, lines.join('\n'));
}

const clearable = {
  'manager-role': 'managerRoleId',
  'ping-role': 'pingRoleId',
} as const;

/** `/settings giveaways clear setting:manager-role|ping-role` */
export async function giveawaysClearCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const setting = interaction.options.getString('setting', true) as keyof typeof clearable;
  const key = clearable[setting];
  const now = Date.now();
  const previous = setGiveawaySettings(db, guildId, { [key]: null }, now)[key];
  const manager = key === 'managerRoleId';
  if (!previous) {
    return interaction.reply(
      errorReply(`There is no giveaway ${manager ? 'manager' : 'ping'} role to clear.`),
    );
  }
  log(
    interaction,
    { kind: manager ? 'manager_role' : 'ping_role', roleId: null, previousRoleId: previous },
    now,
  );
  return done(
    interaction,
    manager
      ? `Cleared the giveaway manager role. Only staff with Manage Messages host giveaways now.`
      : `Cleared the giveaway ping role. New giveaways ping nobody unless the host picks a role.`,
  );
}

/** The one `user` or `role` option of `block` and `unblock`, or the reason it is missing. */
function blockTarget(
  interaction: ChatInputCommandInteraction,
): { kind: GiveawayBlockKind; id: string; bot: boolean } | { problem: string } {
  const user = interaction.options.getUser('user');
  const role = interaction.options.getRole('role');
  if (user && role) return { problem: 'Pick a member or a role, one at a time.' };
  if (user) return { kind: 'user', id: user.id, bot: user.bot };
  if (role) return { kind: 'role', id: role.id, bot: false };
  return { problem: 'Pick a member (`user`) or a role (`role`).' };
}

/** `/settings giveaways block user|role` */
export async function giveawaysBlockCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const picked = blockTarget(interaction);
  if ('problem' in picked) return interaction.reply(errorReply(picked.problem));
  const { kind, id, bot } = picked;
  if (bot)
    return interaction.reply(errorReply('Bots never enter giveaways, so no need to block one.'));
  if (kind === 'role' && id === guildId) {
    return interaction.reply(
      errorReply("Blocking @everyone would stop every giveaway. Use a role, or don't host one."),
    );
  }
  // A drop that fills settles everyone already in without checking the blocklist or roles again,
  // so blocked members' entries in running giveaways go now. For a role that is every holder the
  // bot has cached (fetching the whole member list is too costly): a drop still pays an uncached
  // holder who entered before the block. Classic giveaways check every winner again at the draw.
  const memberIds =
    kind === 'user' ? [id] : [...(interaction.guild?.roles.cache.get(id)?.members.keys() ?? [])];
  const now = Date.now();
  const { result, removedFrom } = db.transaction((tx) => {
    const result = blockFromGiveaways(tx, guildId, kind, id);
    const removedFrom = new Set<number>();
    if (result === 'full') return { result, removedFrom };
    for (const memberId of memberIds) {
      for (const giveawayId of removeMemberEntries(tx, guildId, memberId)) {
        removedFrom.add(giveawayId);
      }
    }
    for (const giveawayId of removedFrom) {
      requestGiveawayCardRefresh(tx, { guildId, id: giveawayId }, now);
    }
    return { result, removedFrom };
  });
  const running = `${removedFrom.size} running giveaway${removedFrom.size === 1 ? '' : 's'}`;
  const removed = removedFrom.size > 0 ? ` and removed from ${running}` : '';
  if (result === 'exists') {
    return interaction.reply(
      errorReply(
        kind === 'user'
          ? `${target(kind, id)} is already blocked from giveaways${removed}.`
          : `<@&${id}> is already blocked from giveaways.${removedFrom.size > 0 ? ` Entries of members holding it were removed from ${running}.` : ''}`,
      ),
    );
  }
  if (result === 'full') {
    return interaction.reply(
      errorReply(
        `You can block at most ${giveawayBlockLimits[kind]} ${kind === 'user' ? 'members' : 'roles'}. Unblock one with \`/settings giveaways unblock\` first.`,
      ),
    );
  }
  log(interaction, { kind: 'blocked', target: kind, id }, now);
  return done(
    interaction,
    kind === 'user'
      ? `<@${id}> is blocked${removed}: they can't enter or win any giveaway here.`
      : `Members with <@&${id}> can't enter or win any giveaway here. Classic giveaways check the role again at the draw.${removedFrom.size > 0 ? ` Entries of the members I could see holding it were removed from ${running}.` : ''}`,
  );
}

/** `/settings giveaways unblock user|role` */
export async function giveawaysUnblockCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const picked = blockTarget(interaction);
  if ('problem' in picked) return interaction.reply(errorReply(picked.problem));
  const { kind, id } = picked;
  if (!unblockFromGiveaways(db, guildId, kind, id)) {
    return interaction.reply(errorReply(`${target(kind, id)} isn't blocked from giveaways.`));
  }
  log(interaction, { kind: 'unblocked', target: kind, id });
  return done(interaction, `${target(kind, id)} can enter giveaways again.`);
}

/** The text of `/settings giveaways blocked`: every blocked member and role, with the limits. */
export function giveawayBlocklistText(users: string[], roles: string[]): string {
  const [members, blockedRoles] = (
    [
      ['user', users],
      ['role', roles],
    ] as const
  ).map(([kind, ids]) =>
    ids.length === 0 ? 'none' : ids.map((id) => target(kind, id)).join(', '),
  );
  return [
    '## Giveaway blocklist',
    `**Members (${users.length}/${giveawayBlockLimits.user}):** ${members}`,
    `**Roles (${roles.length}/${giveawayBlockLimits.role}):** ${blockedRoles}`,
    '-# Blocked members, and members holding a blocked role, can never enter or win a giveaway here. A blocked member who leaves stays blocked. `/settings giveaways block` or `unblock` changes the list.',
  ].join('\n');
}

/** `/settings giveaways blocked`: the blocklist, privately. */
export async function giveawaysBlockedCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  return done(
    interaction,
    giveawayBlocklistText(
      giveawayBlockedIds(db, guildId, 'user'),
      giveawayBlockedIds(db, guildId, 'role'),
    ),
  );
}
