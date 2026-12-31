import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, PermissionFlagsBits } from 'discord.js';
import type { Db } from '../../db/index.js';
import type { AutoRoleTarget } from '../../db/schema.js';
import {
  aiChatBypassRole,
  aiChatChannelContext,
  aiChatChannels,
  aiChatEnabled,
  aiChatPrompt,
  aiChatServerInfo,
} from '../ai-chat/store.js';
import { antinukeHealth, antinukeProblems } from '../antinuke/health.js';
import { antinukeSettings, quarantinedUsers, trustedIds } from '../antinuke/store.js';
import {
  appealsChannelId,
  appealsChannelProblem,
  appealsPingRoleId,
  countOpenAppeals,
} from '../appeals/index.js';
import {
  gateChannelProblem,
  gateOverwriteProblem,
  gateRoleAssignProblem,
  joinGate,
  roleOverwrites,
} from '../gate/index.js';
import {
  giveawayBlockedIds,
  giveawayPingRoleProblem,
  giveawaySettings,
} from '../giveaways/settings.js';
import { hallAllowedChannels, hallChannelProblem, hallSettings } from '../halloffame/index.js';
import {
  honeypot,
  honeypotChannelProblem,
  honeypotNaming,
  honeypotReachGaps,
  honeypotRenameProblem,
} from '../honeypot/index.js';
import { missingBotPermissions } from '../install/permissions.js';
import { logKinds } from '../logs/config.js';
import { escalationRules } from '../moderation/escalation-rules.js';
import { messageLogCoverage } from '../moderation/message-audience.js';
import { missingModerationPermissions } from '../moderation/permissions.js';
import { countTempBans } from '../moderation/temp-bans.js';
import { brokenPanelRoles, rolePanelPostProblem } from '../role-panels/checks.js';
import { rolePanelList, rolePanelRoleList } from '../role-panels/store.js';
import { alwaysRoleIds, assignProblem } from '../roles/index.js';
import { cachedShopRoleProblem } from '../shop/role-checks.js';
import { shopRoleItemList } from '../shop/role-store.js';
import {
  countOpenTickets,
  guildTicketCategories,
  ticketPanelList,
  ticketPermissionProblems,
  ticketQuestionList,
  ticketSettings,
  ticketStaffRoleIds,
} from '../tickets/index.js';
import { botCannotAssign, botFacts, moderatorPermissionProblem, roleFacts } from './autorole.js';
import type { SettingsView } from './cards.js';
import { logChannelProblem } from './channels.js';
import { areGameChannelsRestricted, gameChannels } from './game-channels.js';
import { defaultPrefix, storedPrefix } from './prefix.js';
import {
  autoRoles,
  jackpotRoleId,
  joinLogs,
  logChannelId,
  messageLogsMode,
  moderationDmDefaults,
} from './store.js';

function appealsView(
  db: Db,
  guild: Guild | null,
  guildId: string,
  me: GuildMember | undefined,
): SettingsView['moderation']['appeals'] {
  const channelId = appealsChannelId(db, guildId);
  const open = countOpenAppeals(db, guildId);
  if (!channelId) return { open };
  const channel = guild?.channels.cache.get(channelId);
  const problem = !channel
    ? 'channel no longer exists'
    : guild && me
      ? appealsChannelProblem(channel as never, me, guild.roles.everyone)
      : undefined;
  const pingRoleId = appealsPingRoleId(db, guildId);
  // A new appeal pings its role only while that role can be mentioned (`submit.ts`).
  const pingRole = pingRoleId ? guild?.roles.cache.get(pingRoleId) : undefined;
  const pingProblem = !pingRoleId
    ? undefined
    : !pingRole
      ? 'role no longer exists'
      : !pingRole.mentionable
        ? "it can't be mentioned, so new appeals don't ping it: turn on **Allow anyone to @mention this role** in its settings"
        : undefined;
  return {
    channelId,
    open,
    ...(problem ? { problem } : {}),
    ...(pingRoleId ? { pingRoleId } : {}),
    ...(pingProblem ? { pingProblem } : {}),
  };
}

/** The giveaway settings, with why the manager or ping role can't work. */
function giveawaysView(
  db: Db,
  guild: Guild | null,
  guildId: string,
  me: GuildMember | undefined,
): SettingsView['giveaways'] {
  const { managerRoleId, pingRoleId, dmWinners, loyalty } = giveawaySettings(db, guildId);
  // Without the guild there is nothing to check the roles against.
  const managerProblem =
    managerRoleId && guild && !guild.roles.cache.has(managerRoleId)
      ? 'role no longer exists'
      : undefined;
  const pingProblem =
    pingRoleId && guild
      ? giveawayPingRoleProblem(
          guild.roles.cache.get(pingRoleId),
          me?.permissions?.has(PermissionFlagsBits.MentionEveryone) ?? false,
        )
      : undefined;
  return {
    ...(managerRoleId ? { managerRoleId } : {}),
    ...(managerProblem ? { managerProblem } : {}),
    ...(pingRoleId ? { pingRoleId } : {}),
    ...(pingProblem ? { pingProblem } : {}),
    dmWinners,
    loyalty,
    blockedUsers: giveawayBlockedIds(db, guildId, 'user').length,
    blockedRoleIds: giveawayBlockedIds(db, guildId, 'role'),
  };
}

/** Every role panel, with what stops its card or some of its roles from working. */
function rolePanelsView(db: Db, guild: Guild | null, guildId: string): SettingsView['rolePanels'] {
  return rolePanelList(db, guildId).map((panel) => {
    const broken = guild ? brokenPanelRoles(db, guild, panel).length : 0;
    const problem =
      (guild ? rolePanelPostProblem(guild, panel) : undefined) ??
      (broken > 0
        ? `${broken} of its roles can't be given: see \`/rolepanels panel list\``
        : undefined);
    return {
      title: panel.title,
      channelId: panel.channelId,
      mode: panel.mode,
      roles: rolePanelRoleList(db, guildId, panel.id).length,
      ...(problem ? { problem } : {}),
    };
  });
}

/** Every panel with its ticket types, the ticket settings and what stops tickets working. */
function ticketsView(
  db: Db,
  guild: Guild | null,
  guildId: string,
  me: GuildMember | undefined,
): SettingsView['tickets'] {
  const types = guildTicketCategories(db, guildId);
  const { transcriptChannelId, maxOpen, autoCloseHours } = ticketSettings(db, guildId);
  return {
    panels: ticketPanelList(db, guildId).map((panel) => ({
      title: panel.title,
      channelId: panel.channelId,
      style: panel.style,
      types: types
        .filter((type) => type.panelId === panel.id)
        .map((type) => ({
          label: type.label,
          mode: type.mode,
          staffRoleIds: ticketStaffRoleIds(db, guildId, type.id),
          questions: ticketQuestionList(db, guildId, type.id).length,
        })),
    })),
    ...(transcriptChannelId ? { transcriptChannelId } : {}),
    maxOpen,
    ...(autoCloseHours ? { autoCloseHours } : {}),
    open: countOpenTickets(db, guildId),
    problems: guild ? ticketPermissionProblems(db, guild) : [],
    ...(me?.permissions
      ? {
          missingPermissions: missingBotPermissions(me.permissions)
            .filter(({ areas }) => areas.includes('tickets'))
            .map(({ name }) => name),
        }
      : {}),
  };
}

/**
 * Everything `/settings show` displays, with a problem next to each value the bot can't use. Read
 * from the database and the guild cache; kept out of `index.ts` because it imports the features
 * whose settings it shows.
 */
export function buildSettingsView(
  db: Db,
  guild: Guild | null,
  guildId: string,
  { includeCoverage = true } = {},
): SettingsView {
  const me = guild?.members.me as GuildMember;
  const logs = {} as SettingsView['logs'];
  for (const kind of logKinds) {
    const channelId = logChannelId(db, guildId, kind);
    let problem: string | undefined;
    if (channelId) {
      const channel = guild?.channels.cache.get(channelId);
      problem = channel ? logChannelProblem(channel as never, me) : 'channel no longer exists';
    }
    logs[kind] = { channelId, problem };
  }
  const bot = guild ? botFacts(guild) : { highest: -1, canManageRoles: false };
  const roleView = (target: AutoRoleTarget) =>
    autoRoles(db, guildId, target).map((roleId) => {
      const role = guild?.roles.cache.get(roleId);
      return {
        roleId,
        problem: role
          ? (botCannotAssign(roleFacts(role), bot) ?? moderatorPermissionProblem(roleFacts(role)))
          : 'role no longer exists',
      };
    });
  const bypassRole = aiChatBypassRole(db, guildId);
  const alwaysRoleView = alwaysRoleIds(db, guildId).map((roleId) => {
    const role = guild?.roles.cache.get(roleId);
    if (!role) return { roleId, problem: 'role no longer exists' };
    const facts = roleFacts(role);
    const dangerous = moderatorPermissionProblem(facts)
      ? 'That role has moderator permissions'
      : undefined;
    return { roleId, problem: assignProblem(facts, bot) ?? dangerous };
  });
  const jackpotRole = jackpotRoleId(db, guildId);
  const customPrefix = storedPrefix(db, guildId);
  const jackpotRoleObject = jackpotRole ? guild?.roles.cache.get(jackpotRole) : undefined;
  const pot = honeypot(db, guildId);
  const potNaming = honeypotNaming(db, guildId);
  let potProblem: string | undefined;
  let potRenameProblem: string | undefined;
  let potReachGaps: string[] = [];
  if (pot.channelId) {
    const channel = guild?.channels.cache.get(pot.channelId);
    potProblem = channel
      ? honeypotChannelProblem(channel as never, me)
      : 'channel no longer exists';
    const everyone = guild?.roles.everyone;
    if (channel && everyone && !potProblem) {
      potReachGaps = honeypotReachGaps(channel as never, everyone);
    }
    if (channel && potNaming.rotation !== 'off') {
      // A failed scheduled rename stays reported until a rename works or the rotation changes.
      potRenameProblem =
        honeypotRenameProblem(channel as never, me) ??
        (potNaming.blocked ? 'its last scheduled rename failed' : undefined);
    }
  }
  const hall = hallSettings(db, guildId);
  let hallProblem: string | undefined;
  if (hall.channelId) {
    const channel = guild?.channels.cache.get(hall.channelId);
    hallProblem = channel ? hallChannelProblem(channel as never, me) : 'channel no longer exists';
  }
  const gate = joinGate(db, guildId);
  let gateProblem: string | undefined;
  if (gate.channelId) {
    const channel = guild?.channels.cache.get(gate.channelId);
    const role = gate.roleId ? guild?.roles.cache.get(gate.roleId) : undefined;
    gateProblem = !channel
      ? 'channel no longer exists'
      : (gateChannelProblem(channel as never, me) ??
        (role && guild
          ? (gateRoleAssignProblem(roleFacts(role), bot) ??
            gateOverwriteProblem(role.id, roleOverwrites(guild.channels.cache.values(), role.id)))
          : 'role no longer exists'));
  }
  const kickProblem =
    gate.minAgeDays > 0 &&
    gate.ageAction === 'kick' &&
    me?.permissions &&
    !me.permissions.has(PermissionFlagsBits.KickMembers)
      ? "I can't kick young accounts without **Kick Members**"
      : undefined;
  const mode = messageLogsMode(db, guildId);
  const antinuke = antinukeSettings(db, guildId);
  return {
    antinuke: {
      settings: antinuke,
      // Nothing to fix while it is off.
      problems:
        antinuke.enabled && guild ? antinukeProblems(antinuke, antinukeHealth(guild, me)) : [],
      trusted: trustedIds(db, guildId).length,
      quarantined: quarantinedUsers(db, guildId).length,
    },
    gate: {
      channelId: gate.channelId,
      roleId: gate.roleId,
      minAgeDays: gate.minAgeDays,
      ageAction: gate.ageAction,
      problem: gateProblem,
      kickProblem,
    },
    moderation: {
      dm: moderationDmDefaults(db, guildId),
      coverage:
        includeCoverage && mode !== 'off' && guild ? messageLogCoverage(db, guild) : undefined,
      missingPermissions: me?.permissions
        ? missingModerationPermissions(me.permissions)
        : undefined,
      timedBans: countTempBans(db, guildId),
      appeals: appealsView(db, guild, guildId, me),
      escalation: escalationRules(db, guildId),
    },
    tickets: ticketsView(db, guild, guildId, me),
    giveaways: giveawaysView(db, guild, guildId, me),
    hallOfFame: {
      channelId: hall.channelId,
      threshold: hall.threshold,
      allowed: hallAllowedChannels(db, guildId),
      problem: hallProblem,
    },
    prefix: {
      ...(customPrefix ? { custom: customPrefix } : {}),
      default: defaultPrefix(),
    },
    jackpotRole: {
      roleId: jackpotRole,
      problem: jackpotRole
        ? jackpotRoleObject
          ? (botCannotAssign(roleFacts(jackpotRoleObject), bot) ??
            moderatorPermissionProblem(roleFacts(jackpotRoleObject)))
          : 'role no longer exists'
        : undefined,
    },
    shopRoles: shopRoleItemList(db, guildId).map(({ roleId, price, durationMs }) => ({
      roleId,
      price,
      durationMs,
      problem: guild ? cachedShopRoleProblem(db, guild, roleId) : undefined,
    })),
    honeypot: {
      channelId: pot.channelId,
      kicks: pot.kicks,
      lastCaughtAt: pot.lastCaughtAt,
      rotation: potNaming.rotation,
      problem: potProblem,
      renameProblem: potRenameProblem,
      reachGaps: potReachGaps,
    },
    autoRoles: { member: roleView('member'), bot: roleView('bot') },
    logs,
    messageLogsMode: mode,
    joinLogs: joinLogs(db, guildId),
    alwaysRoles: alwaysRoleView,
    rolePanels: rolePanelsView(db, guild, guildId),
    gameChannels: areGameChannelsRestricted(db, guildId) ? gameChannels(db, guildId) : undefined,
    aiChat: {
      enabled: aiChatEnabled(db, guildId),
      channels: aiChatChannels(db, guildId),
      channelContext: aiChatChannelContext(db, guildId),
      serverInfo: aiChatServerInfo(db, guildId),
      promptLength: Array.from(aiChatPrompt(db, guildId) ?? '').length,
      available: container.aiChat !== undefined,
      ...(bypassRole
        ? {
            bypassRole: {
              roleId: bypassRole,
              ...(guild && !guild.roles.cache.has(bypassRole)
                ? { problem: 'role no longer exists' }
                : {}),
            },
          }
        : {}),
    },
  };
}
