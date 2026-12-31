import {
  ActionRowBuilder,
  type ContainerBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import type {
  AutoRoleTarget,
  GateAgeAction,
  HoneypotRotation,
  RolePanelMode,
  TicketMode,
  TicketPanelStyle,
} from '../../db/schema.js';
import { antinukeSettingsText } from '../antinuke/report.js';
import type { AntinukeSettings } from '../antinuke/store.js';
import { gateAgeText } from '../gate/cards.js';
import type { LogKind } from '../logs/config.js';
import { type EscalationRule, escalationRuleText } from '../moderation/escalation-rules.js';
import { staffText } from '../moderation/staff-text.js';
import { rolePanelModeText } from '../role-panels/cards.js';
import { shopDurationText } from '../shop/role-text.js';
import { ticketModeText } from '../tickets/log-text.js';
import { accents, card, discordTime } from '../ui/index.js';
import { encodeSettingsSectionId, type SettingsSection } from './custom-ids.js';
import type { MessageLogsMode, ModerationDmDefaults } from './store.js';

export const settingsNeedsManageServer =
  'You need the Manage Server permission to use `/settings`.';

export const logChannelAlreadySet = (kind: LogKind, id: string) =>
  `<#${id}> is already the ${kind} log channel.`;

export interface SettingsView {
  autoRoles: Record<AutoRoleTarget, { roleId: string; problem?: string }[]>;
  alwaysRoles: { roleId: string; problem?: string }[];
  /** `/rolepanels`: each panel, with what stops it or some of its roles from working. */
  rolePanels: {
    title: string;
    channelId: string;
    mode: RolePanelMode;
    roles: number;
    problem?: string;
  }[];
  logs: Record<LogKind, { channelId?: string; problem?: string }>;
  messageLogsMode: MessageLogsMode;
  /** Whether joins and leaves are posted to the mod log. */
  joinLogs: boolean;
  /** Undefined means unrestricted; an empty allowlist means games are paused. */
  gameChannels: string[] | undefined;
  /** AI chat: on for this server, the channels it is limited to (none: every channel) and whether this bot has an API key. */
  aiChat: {
    enabled: boolean;
    channels: string[];
    channelContext: boolean;
    serverInfo: boolean;
    promptLength: number;
    available: boolean;
    /** The role answered in every channel, and why it can't work. */
    bypassRole?: { roleId: string; problem?: string };
  };
  honeypot: {
    channelId?: string;
    kicks: number;
    lastCaughtAt?: number;
    /** How often the bot renames it from the name list. */
    rotation: HoneypotRotation;
    problem?: string;
    /** Why a rotating honeypot can't be renamed. */
    renameProblem?: string;
    /** What `@everyone` lacks there to post (and so be caught). */
    reachGaps?: string[];
  };
  gate: {
    channelId?: string;
    roleId?: string;
    minAgeDays: number;
    ageAction: GateAgeAction;
    /** Why the panel's channel or role can't work. */
    problem?: string;
    /** Why young accounts can't be kicked on join. */
    kickProblem?: string;
  };
  antinuke: {
    settings: AntinukeSettings;
    /** What stops it working, from `antinukeProblems`; empty while it is off. */
    problems: string[];
    trusted: number;
    quarantined: number;
  };
  jackpotRole: { roleId?: string; problem?: string };
  /** Roles sold in `/shop`, cheapest first, with why one can't be sold now. */
  shopRoles: { roleId: string; price: number; durationMs: number | null; problem?: string }[];
  /** The server's own prefix for prefix commands (none: the default) and the bot's default. */
  prefix: { custom?: string; default: string };
  hallOfFame: { channelId?: string; threshold: number; allowed: string[]; problem?: string };
  /** Giveaway settings: the manager and default ping roles with why each can't work, winner DMs, the loyalty bonus default and the blocklist. */
  giveaways: {
    managerRoleId?: string;
    managerProblem?: string;
    pingRoleId?: string;
    pingProblem?: string;
    dmWinners: boolean;
    loyalty: boolean;
    blockedUsers: number;
    blockedRoleIds: string[];
  };
  moderation: {
    dm: ModerationDmDefaults;
    /** How many text channels pass the message log privacy check; undefined while it is off. */
    coverage?: { checked: number; passing: number; whyNone?: string };
    /** Server-level bot permissions moderation lacks; undefined when they could not be read. */
    missingPermissions?: { name: string; blocks: string; kind: 'action' | 'log' }[];
    /** Timed bans waiting for Tincazz to lift them. */
    timedBans: number;
    /**
     * Ban appeals: the channel (off without one), the open count and why it can't work, and the
     * role each new appeal pings with why it can't.
     */
    appeals: {
      channelId?: string;
      open: number;
      problem?: string;
      pingRoleId?: string;
      pingProblem?: string;
    };
    /** Warning escalation rules, fewest warnings first. */
    escalation: EscalationRule[];
  };
  tickets: {
    /** Each panel, oldest first, with its ticket types in panel order. */
    panels: {
      title: string;
      channelId: string;
      style: TicketPanelStyle;
      types: { label: string; mode: TicketMode; staffRoleIds: string[]; questions: number }[];
    }[];
    /** Where closed tickets' transcripts go; none: they leave no transcript. */
    transcriptChannelId?: string;
    maxOpen: number;
    /** Hours without a message before an open ticket closes; none: never. */
    autoCloseHours?: number;
    /** Open tickets in the server. */
    open: number;
    /** What stops tickets working, each naming the command that fixes it. */
    problems: string[];
    /** Server-level permissions tickets use that the bot lacks; undefined when unreadable. */
    missingPermissions?: string[];
  };
}

/** Discord's limit for the text of one message. */
const maxLength = 4000;

/** Hall of Fame allowed channels listed before saying how many more there are. */
const hallAllowedShown = 15;

/** Problems listed on the overview before pointing at the sections for the rest. */
const problemsShown = 8;

/** The Hall of Fame's guards are explained in its guide; the settings card only links it. */
const hallGuide =
  '-# What the Hall of Fame skips and why: [the Hall of Fame guide](https://github.com/cazzwastaken/tincazz/blob/main/docs/halloffame.md).';

export const messageLogsLabels: Record<MessageLogsMode, string> = {
  off: 'off',
  metadata: 'deleted messages, without text',
  content: 'edits and deletions, with text',
};

/** The `/settings logs messages` choices as Discord shows them. */
export const messageLogsChoiceNames: Record<MessageLogsMode, string> = {
  off: 'Off',
  metadata: 'Deleted messages, without text',
  content: 'Edits and deletions, with text',
};

const dmText = ({ notify, includeReason }: ModerationDmDefaults) =>
  notify ? `on, ${includeReason ? 'with' : 'without'} the reason` : 'off';

interface Layout {
  compact: boolean;
  /** How many entries a long list (channels, roles, ticket panels) names before a count. */
  listShown: number;
}

const joinNames = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const warn = (problem?: string) => (problem ? ` ⚠️ ${problem}` : '');
const cmd = (text: string) => ` · \`${text}\``;
const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The first `shown` mentions, then how many more; only the count when none is shown. */
function mentionList(ids: string[], shown: number, kind: 'channel' | 'role'): string {
  const listed = ids
    .slice(0, shown)
    .map((id) => (kind === 'channel' ? `<#${id}>` : `<@&${id}>`))
    .join(', ');
  const more = ids.length - Math.min(shown, ids.length);
  if (more === 0) return listed;
  return listed ? `${listed} and ${more} more` : count(more, kind);
}

const logLabels: Record<LogKind, string> = {
  mod: 'Mod log',
  config: 'Config log',
  economy: 'Economy log',
};
const logOrder: LogKind[] = ['mod', 'config', 'economy'];

/** One overview line: whether a feature is on, a short state and the command that changes it. */
interface FeatureLine {
  on: boolean;
  name: string;
  state: string;
  command: string;
}

interface SectionSpec {
  id: Exclude<SettingsSection, 'overview'>;
  label: string;
  description: string;
  features(view: SettingsView): FeatureLine[];
  /** Short problems for the overview, each naming the command that fixes it. */
  problems(view: SettingsView): string[];
  lines(view: SettingsView, layout: Layout): string[];
}

function gamesState(view: SettingsView, shown: number) {
  const allowed = view.gameChannels;
  if (!allowed) return 'every channel';
  if (allowed.length === 0) return 'none: games are paused';
  return mentionList(allowed, shown, 'channel');
}

const listText = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');

/** Set features whose failures are only reported to the config log. */
function configAlertFeatures(view: SettingsView): string[] {
  const features: string[] = [];
  if (view.autoRoles.member.length + view.autoRoles.bot.length > 0) features.push('Auto-roles');
  if (view.alwaysRoles.length > 0) features.push(features.length ? 'always-roles' : 'Always-roles');
  if (view.hallOfFame.channelId)
    features.push(features.length ? 'the Hall of Fame' : 'The Hall of Fame');
  return features;
}

const escalationPermissions = {
  timeout: 'Moderate Members',
  kick: 'Kick Members',
  ban: 'Ban Members',
} as const;

/** The bot permissions the escalation rules need but the bot lacks. */
function escalationBlocked(view: SettingsView): string[] {
  const missing = new Set((view.moderation.missingPermissions ?? []).map(({ name }) => name));
  const needed = new Set(
    view.moderation.escalation.map(({ action }) => escalationPermissions[action]),
  );
  return [...needed].filter((name) => missing.has(name));
}

function gateState(gate: SettingsView['gate']): string {
  const parts: string[] = [];
  if (gate.channelId) parts.push(`<#${gate.channelId}>`);
  if (gate.minAgeDays > 0) {
    parts.push(`${count(gate.minAgeDays, 'day')} minimum age (${gate.ageAction})`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'off';
}

function hallPeople(threshold: number) {
  return count(threshold, 'person', 'people');
}

function giveawaysState({ giveaways }: SettingsView): string {
  const parts = [
    ...(giveaways.managerRoleId ? [`managers <@&${giveaways.managerRoleId}>`] : []),
    ...(giveaways.pingRoleId ? [`pings <@&${giveaways.pingRoleId}>`] : []),
    ...(giveaways.dmWinners ? ['winner DMs'] : []),
    ...(giveaways.loyalty ? ['loyalty bonus'] : []),
  ];
  const blocked = giveaways.blockedUsers + giveaways.blockedRoleIds.length;
  if (blocked > 0) parts.push(`${blocked.toLocaleString('en-US')} blocked`);
  return parts.length > 0 ? parts.join(', ') : 'defaults';
}

function giveawayLines({ giveaways }: SettingsView, listShown: number): string[] {
  const { managerRoleId, pingRoleId, blockedUsers, blockedRoleIds } = giveaways;
  const blocked = [
    ...(blockedRoleIds.length > 0
      ? [`roles ${mentionList(blockedRoleIds, listShown, 'role')}`]
      : []),
    ...(blockedUsers > 0 ? [count(blockedUsers, 'member')] : []),
  ];
  return [
    `**Giveaway managers:** ${managerRoleId ? `<@&${managerRoleId}> (no Manage Messages needed)${warn(giveaways.managerProblem)}` : 'not set (staff with Manage Messages host)'}${cmd('/settings giveaways set')}`,
    `**Giveaway ping:** ${pingRoleId ? `<@&${pingRoleId}>${warn(giveaways.pingProblem)}` : 'nobody unless the host picks a role'}${cmd('/settings giveaways set')}`,
    `**Giveaway winner DMs:** ${giveaways.dmWinners ? 'on' : 'off (the announcement mentions the winners)'}${cmd('/settings giveaways set')}`,
    `**Giveaway loyalty bonus:** ${giveaways.loyalty ? 'on for new giveaways' : 'off unless the host turns it on'}${cmd('/settings giveaways set')}`,
    `**Giveaway blocklist:** ${blocked.length > 0 ? blocked.join(', ') : 'nobody'}${cmd('/settings giveaways block')}`,
    '-# `/settings giveaways clear` removes a role; `/settings giveaways blocked` lists everyone blocked.',
  ];
}

const rolePanelRoleCount = ({ rolePanels }: SettingsView) =>
  rolePanels.reduce((sum, panel) => sum + panel.roles, 0);

/** A line per role panel, or their count when the section is compact. */
function rolePanelLines(view: SettingsView, compact: boolean): string[] {
  const { rolePanels } = view;
  const guide = '-# `/rolepanels panel create`, then `role add`; `panel list` shows every role.';
  if (rolePanels.length === 0) return ['**Role panels:** none', guide];
  if (compact) {
    const broken = rolePanels.filter(({ problem }) => problem).length;
    return [
      `**Role panels:** ${count(rolePanels.length, 'panel')}, ${count(rolePanelRoleCount(view), 'role')}${broken > 0 ? ` ⚠️ ${broken} can't fully work` : ''}`,
      guide,
    ];
  }
  return [
    ...rolePanels.map(
      (panel) =>
        `**Role panel ${staffText(panel.title)}:** <#${panel.channelId}> · ${count(panel.roles, 'role')} · ${rolePanelModeText[panel.mode]}${warn(panel.problem)}`,
    ),
    guide,
  ];
}

/** Every sold role with its price; the ones that can't be sold first, so a cut list keeps them. */
function shopRoleLines({ shopRoles }: SettingsView, listShown: number): string[] {
  if (shopRoles.length === 0) {
    return [`**Role shop:** no roles for sale${cmd('/settings shop add')}`];
  }
  const sorted = [
    ...shopRoles.filter(({ problem }) => problem),
    ...shopRoles.filter(({ problem }) => !problem),
  ];
  const shown = sorted.slice(0, listShown);
  const more = sorted.length - shown.length;
  return [
    `**Role shop:** ${count(shopRoles.length, 'role')}${cmd('/settings shop add` or `remove')}`,
    ...shown.map(
      ({ roleId, price, durationMs, problem }) =>
        `- <@&${roleId}>: ${price.toLocaleString('en-US')} coins, ${shopDurationText(durationMs)}${warn(problem)}`,
    ),
    ...(more > 0 && shown.length > 0 ? [`-# And ${count(more, 'more role')}.`] : []),
  ];
}

/** The sections of `/settings show`, in menu order. Each line names the command that changes it. */
export const settingsSections: readonly SectionSpec[] = [
  {
    id: 'logs',
    label: 'Logs',
    description: 'Where the mod, config and economy logs go',
    features: (view) => {
      const set = logOrder.filter((kind) => view.logs[kind].channelId);
      return [
        {
          on: set.length > 0,
          name: 'Logs',
          state:
            set.length === 0
              ? 'off'
              : set.length === logOrder.length
                ? 'all three routes set'
                : `${set.join(' and ')} set`,
          command: '/settings logs set',
        },
      ];
    },
    problems: (view) => {
      const problems = logOrder.flatMap((kind) => {
        const { channelId, problem } = view.logs[kind];
        return channelId && problem
          ? [`${logLabels[kind]} <#${channelId}>: ${problem}${cmd('/settings logs set')}`]
          : [];
      });
      const alerting = configAlertFeatures(view);
      if (alerting.length > 0 && !view.logs.config.channelId) {
        problems.push(
          `${listText(alerting)} ${alerting.length === 1 ? 'is' : 'are'} set but there is no config log, so nobody sees when ${alerting.length === 1 ? 'it fails' : 'they fail'}${cmd('/settings logs set type:config')}`,
        );
      }
      return problems;
    },
    lines: (view) => [
      ...logOrder.map((kind) => {
        const { channelId, problem } = view.logs[kind];
        return `**${logLabels[kind]}:** ${channelId ? `<#${channelId}>${warn(problem)}` : 'not set'}`;
      }),
      ...(view.logs.config.channelId || configAlertFeatures(view).length === 0
        ? []
        : [
            `⚠️ ${listText(configAlertFeatures(view))} report their failures only to the config log.`,
          ]),
      '-# Change with `/settings logs set` (type `all` puts every log in one channel) or `/settings logs clear`. Keep the mod log staff-only: case cards carry reasons.',
    ],
  },
  {
    id: 'moderation',
    label: 'Moderation',
    description: 'Message logging, DMs, warning escalation and bot permissions',
    features: (view) => [
      {
        on: view.messageLogsMode !== 'off',
        name: 'Message logging',
        state: messageLogsLabels[view.messageLogsMode],
        command: '/settings logs messages',
      },
      {
        on: view.joinLogs,
        name: 'Join and leave log',
        state: view.joinLogs ? 'on' : 'off',
        command: '/settings logs joins',
      },
      {
        on: view.moderation.dm.notify,
        name: 'Moderation DMs',
        state: dmText(view.moderation.dm),
        command: '/settings moderation dm',
      },
      {
        on: Boolean(view.moderation.appeals.channelId),
        name: 'Ban appeals',
        state: view.moderation.appeals.channelId
          ? `<#${view.moderation.appeals.channelId}>, ${view.moderation.appeals.open.toLocaleString('en-US')} open`
          : 'off',
        command: '/settings appeals set',
      },
      {
        on: view.moderation.escalation.length > 0,
        name: 'Warning escalation',
        state:
          view.moderation.escalation.length > 0
            ? count(view.moderation.escalation.length, 'rule')
            : 'off',
        command: '/settings escalation add',
      },
    ],
    problems: (view) => {
      const problems: string[] = [];
      const { coverage, missingPermissions } = view.moderation;
      const blocked = escalationBlocked(view);
      if (blocked.length > 0) {
        problems.push(
          `Warning escalation is skipped while I'm missing ${listText(blocked.map((name) => `**${name}**`))}: open **Moderation**`,
        );
      }
      const { appeals } = view.moderation;
      if (appeals.channelId && appeals.problem) {
        problems.push(
          `Ban appeals can't be posted in <#${appeals.channelId}>: ${appeals.problem}${cmd('/settings appeals set')}`,
        );
      }
      // Each appeal's ban check needs Ban Members, so none gets through without it.
      if (appeals.channelId && missingPermissions?.some(({ name }) => name === 'Ban Members')) {
        problems.push(
          "Ban appeals are on, but without **Ban Members** I can't check a ban, so no appeal gets through: grant it to my role",
        );
      }
      if (appeals.channelId && appeals.pingRoleId && appeals.pingProblem) {
        problems.push(
          `Ban appeals ping <@&${appeals.pingRoleId}>: ${appeals.pingProblem}${cmd('/settings appeals set')}`,
        );
      }
      const { timedBans } = view.moderation;
      if (timedBans > 0 && missingPermissions?.some(({ name }) => name === 'Ban Members')) {
        problems.push(
          `${count(timedBans, 'timed ban')} ${timedBans === 1 ? 'is' : 'are'} waiting, but I can't lift them without **Ban Members**: grant it to my role, or lift them with \`/unban\``,
        );
      }
      if (timedBans > 0 && !view.logs.mod.channelId) {
        problems.push(
          `${count(timedBans, 'timed ban')} ${timedBans === 1 ? 'is' : 'are'} waiting but there is no mod log, so nobody sees when they are lifted or fail${cmd('/settings logs set type:mod')}`,
        );
      }
      if (view.joinLogs && !view.logs.mod.channelId) {
        problems.push(
          `The join and leave log is on but no mod log is set${cmd('/settings logs set')}`,
        );
      }
      if (view.messageLogsMode !== 'off' && !view.logs.mod.channelId) {
        problems.push(`Message logging is on but no mod log is set${cmd('/settings logs set')}`);
      } else if (coverage && coverage.checked > 0 && coverage.passing === 0) {
        problems.push(
          'Message logging is on but no text channel passes the privacy check: open **Moderation** to see which channel permissions block it',
        );
      }
      // Staff commands say what they lack when used. Missing log permissions only show here.
      const silent = view.logs.mod.channelId
        ? (missingPermissions ?? []).filter(({ kind }) => kind === 'log')
        : [];
      if (silent.length > 0) {
        problems.push(
          `I'm missing ${silent.map(({ name }) => `**${name}**`).join(', ')}, so some mod log cards are never posted: open **Moderation**`,
        );
      }
      return problems;
    },
    lines: (view) => {
      const { coverage, missingPermissions, dm } = view.moderation;
      const lines = [
        `**Message logging:** ${messageLogsLabels[view.messageLogsMode]}${cmd('/settings logs messages')}`,
      ];
      if (view.messageLogsMode !== 'off') {
        if (!view.logs.mod.channelId) {
          lines.push('⚠️ No mod log is set, so nothing is posted. Use `/settings logs set`.');
        } else if (coverage) {
          lines.push(
            `**Channels logged:** ${coverage.passing} of ${count(coverage.checked, 'text channel')} pass the privacy check`,
          );
          if (coverage.whyNone) lines.push(`⚠️ ${coverage.whyNone}`);
        }
      }
      lines.push(
        `**Join and leave log:** ${view.joinLogs ? 'on' : 'off'}${cmd('/settings logs joins')}`,
      );
      if (view.joinLogs && !view.logs.mod.channelId) {
        lines.push('⚠️ No mod log is set, so no join or leave is posted. Use `/settings logs set`.');
      }
      const { timedBans } = view.moderation;
      const cannotLift = missingPermissions?.some(({ name }) => name === 'Ban Members');
      lines.push(
        `**Timed bans:** ${timedBans === 0 ? 'none' : `${timedBans.toLocaleString('en-US')} waiting to be lifted`}${timedBans > 0 && cannotLift ? " ⚠️ I can't lift them without **Ban Members**" : ''}`,
        '-# `/ban duration` bans until a set time; `/ban` again changes or removes it.',
        `**DMs to punished members:** ${dmText(dm)}${cmd('/settings moderation dm')}`,
        '-# Staff can still choose per action with `notify` and `include-reason`. Notes never DM.',
      );
      const { appeals } = view.moderation;
      lines.push(
        `**Ban appeals:** ${appeals.channelId ? `in <#${appeals.channelId}>, ${appeals.open.toLocaleString('en-US')} open${warn(appeals.problem)}${cannotLift ? " ⚠️ I can't check bans without **Ban Members**, so no appeal gets through" : ''}` : 'off'}${cmd('/settings appeals set` or `clear')}`,
      );
      if (appeals.channelId) {
        lines.push(
          `**Appeal pings:** ${appeals.pingRoleId ? `<@&${appeals.pingRoleId}>${warn(appeals.pingProblem)}` : 'nobody'}${cmd('/settings appeals set` with `ping-role')}`,
        );
      }
      lines.push(
        appeals.channelId
          ? '-# Ban DMs are sent by default and carry an Appeal button; members with Ban Members accept or deny each appeal once.'
          : '-# Once on, ban DMs carry an Appeal button and appeals are posted in a staff-only channel.',
      );
      const { escalation } = view.moderation;
      lines.push(
        `**Warning escalation:** ${escalation.length === 0 ? 'off' : escalation.map(escalationRuleText).join(', ')}${cmd('/settings escalation add` or `remove')}`,
      );
      const blocked = escalationBlocked(view);
      if (blocked.length > 0) {
        lines.push(
          `⚠️ Rules that need ${listText(blocked.map((name) => `**${name}**`))} are skipped until I have it.`,
        );
      }
      if (escalation.length > 0) {
        lines.push(
          '-# A warning that brings a member to exactly that many active warnings also applies the action, if the warning moderator and I both may. One DM covers both.',
        );
      }
      if (!missingPermissions) {
        lines.push("**Bot permissions:** I couldn't read my permissions in this server.");
      } else if (missingPermissions.length === 0) {
        lines.push('**Bot permissions:** everything moderation needs at server level.');
      } else {
        lines.push(
          '**Bot permissions:** missing at server level',
          ...missingPermissions.map(({ name, blocks }) => `⚠️ **${name}** blocks ${blocks}`),
          '-# Grant them to my role in Server Settings > Roles.',
        );
      }
      return lines;
    },
  },
  {
    id: 'protection',
    label: 'Protection',
    description: 'The honeypot, the join gate and anti-nuke',
    features: (view) => [
      {
        on: Boolean(view.honeypot.channelId),
        name: 'Honeypot',
        state: view.honeypot.channelId ? `<#${view.honeypot.channelId}>` : 'off',
        command: '/settings honeypot set',
      },
      {
        on: Boolean(view.gate.channelId) || view.gate.minAgeDays > 0,
        name: 'Join gate',
        state: gateState(view.gate),
        command: '/settings gate set',
      },
      {
        on: view.antinuke.settings.enabled,
        name: 'Anti-nuke',
        state: view.antinuke.settings.enabled
          ? antinukeSettingsText(view.antinuke.settings)
          : 'off',
        command: '/antinuke enable',
      },
    ],
    problems: ({ honeypot, gate, antinuke }) => {
      const problems: string[] = [];
      if (honeypot.channelId && honeypot.problem) {
        problems.push(
          `Honeypot <#${honeypot.channelId}>: ${honeypot.problem}${cmd('/settings honeypot set')}`,
        );
      }
      if (honeypot.channelId && honeypot.renameProblem) {
        problems.push(
          `Honeypot <#${honeypot.channelId}>: its ${honeypot.rotation} rename can't happen: ${honeypot.renameProblem}${cmd('/settings honeypot rotate')}`,
        );
      }
      if (gate.channelId && gate.problem) {
        problems.push(
          `Join gate <#${gate.channelId}>: members can't verify: ${gate.problem}${cmd('/settings gate set')}`,
        );
      }
      if (gate.kickProblem)
        problems.push(`Join gate: ${gate.kickProblem}${cmd('/settings gate age')}`);
      for (const problem of antinuke.problems) {
        problems.push(`Anti-nuke: ${problem}${cmd('/antinuke status')}`);
      }
      if (antinuke.quarantined > 0) {
        problems.push(
          `Anti-nuke: ${count(antinuke.quarantined, 'member')} quarantined; the owner or a highest-role admin can lift it${cmd('/antinuke restore')}`,
        );
      }
      return problems;
    },
    lines: (view) => {
      const { honeypot, gate, antinuke } = view;
      const lines = [
        `**Honeypot:** ${honeypot.channelId ? `<#${honeypot.channelId}> · ${count(honeypot.kicks, 'kick')}${honeypot.lastCaughtAt === undefined ? '' : `, last ${discordTime(honeypot.lastCaughtAt)}`}${warn(honeypot.problem)}` : 'not set'}${cmd('/settings honeypot set')}`,
        '-# A member who posts there is softbanned (their last hour of messages is deleted). Stop with `/settings honeypot clear`.',
        ...(honeypot.channelId && honeypot.reachGaps && honeypot.reachGaps.length > 0
          ? [
              `-# ⚠️ \`@everyone\` lacks ${joinNames(honeypot.reachGaps)} there, so an account without them can't post and isn't caught. Fine if a role every member has allows them.`,
            ]
          : []),
        ...(honeypot.channelId
          ? [
              `**Honeypot name:** ${honeypot.rotation === 'off' ? 'kept' : `a new one from the list, ${honeypot.rotation}`}${warn(honeypot.renameProblem)}${cmd('/settings honeypot rotate')}`,
            ]
          : []),
        `**Join gate:** ${gate.channelId && gate.roleId ? `the panel in <#${gate.channelId}> gives <@&${gate.roleId}>${warn(gate.problem)}` : 'not set'}${cmd('/settings gate set')}`,
        `**Account age:** ${gateAgeText(gate)}${warn(gate.kickProblem)}${cmd('/settings gate age')}`,
      ];
      if (gate.channelId && gate.roleId) {
        lines.push(
          `-# Channel permissions are yours: hide the gated channels from \`@everyone\` and allow <@&${gate.roleId}>. Members who joined earlier need the role too (\`/role add-all\` or \`/role add\`). Turn it off with \`/settings gate clear\`.`,
        );
        if (view.autoRoles.member.length + view.alwaysRoles.length > 0) {
          lines.push(
            '⚠️ Auto-roles and always-roles are still given on join, before anyone verifies: make sure none of them opens the gated channels.',
          );
        }
      }
      lines.push(
        `**Anti-nuke:** ${antinuke.settings.enabled ? `on: ${antinukeSettingsText(antinuke.settings)}` : 'off'} · ${count(antinuke.trusted, 'trusted ID')} · ${count(antinuke.quarantined, 'quarantine')}${cmd('/antinuke status')}`,
        ...antinuke.problems.map((problem) => `⚠️ ${problem}`),
        '-# The server owner or an administrator holding its highest role manages this with `/antinuke`. Bans, kicks, member prunes, and channel and role deletes count. Trusted users and bots still trigger alerts, but are not quarantined.',
      );
      return lines;
    },
  },
  {
    id: 'members',
    label: 'Members and roles',
    description: 'Auto-roles, always-roles and role panels',
    features: (view) => {
      const { member, bot } = view.autoRoles;
      return [
        {
          on: member.length + bot.length > 0,
          name: 'Auto-roles',
          state:
            member.length + bot.length === 0
              ? 'none'
              : `${count(member.length, 'role')} for members, ${count(bot.length, 'role')} for bots`,
          command: '/settings autorole add',
        },
        {
          on: view.alwaysRoles.length > 0,
          name: 'Always-roles',
          state: view.alwaysRoles.length === 0 ? 'none' : count(view.alwaysRoles.length, 'role'),
          command: '/settings alwaysrole add',
        },
        {
          on: view.rolePanels.length > 0,
          name: 'Role panels',
          state:
            view.rolePanels.length === 0
              ? 'none'
              : `${count(view.rolePanels.length, 'panel')}, ${count(rolePanelRoleCount(view), 'role')} members can pick`,
          command: '/rolepanels panel create',
        },
      ];
    },
    problems: (view) => {
      const roles = [...view.autoRoles.member, ...view.autoRoles.bot, ...view.alwaysRoles];
      const broken = roles.filter(({ problem }) => problem);
      const panels = view.rolePanels.filter(({ problem }) => problem);
      return [
        ...(broken.length > 0
          ? [
              `${count(broken.length, 'auto-role or always-role', 'auto-roles or always-roles')} can't be given: open **Members and roles**`,
            ]
          : []),
        ...(panels.length > 0
          ? [`${count(panels.length, 'role panel')} can't fully work · \`/rolepanels panel list\``]
          : []),
      ];
    },
    lines: (view, { compact }) => {
      // Compact: warnings are numbered, and each distinct one is written out once below.
      const legend: string[] = [];
      const all = [...view.autoRoles.member, ...view.autoRoles.bot, ...view.alwaysRoles];
      const problems = all.flatMap(({ problem }) => (problem ? [problem] : []));
      // A warning repeated on several roles is written once, even when the full text would fit.
      const numbered = compact || new Set(problems).size < problems.length;
      const roleWarn = (problem?: string) => {
        if (!numbered || !problem) return warn(problem);
        if (!legend.includes(problem)) legend.push(problem);
        return ` ⚠️${legend.indexOf(problem) + 1}`;
      };
      const roleList = (entries: SettingsView['alwaysRoles']) =>
        entries.length === 0
          ? 'none'
          : entries.map((r) => `<@&${r.roleId}>${roleWarn(r.problem)}`).join(', ');
      const lines = [
        `**Auto-roles (members):** ${roleList(view.autoRoles.member)}`,
        `**Auto-roles (bots):** ${roleList(view.autoRoles.bot)}`,
        '-# `/settings autorole add` or `remove` (`target:bots` for bots).',
        `**Always-roles:** ${roleList(view.alwaysRoles)}`,
        '-# `/settings alwaysrole add` or `remove`.',
        ...rolePanelLines(view, compact),
      ];
      if (legend.length > 0) {
        lines.push(
          `**Role warnings:** ${legend.map((text, i) => `⚠️${i + 1} ${text}`).join(' · ')}`,
        );
      }
      return lines;
    },
  },
  {
    id: 'community',
    label: 'Games and community',
    description: 'The prefix, jackpot and shop roles, games, AI chat, Hall of Fame and giveaways',
    features: (view) => [
      {
        on: view.prefix.custom !== undefined,
        name: 'Command prefix',
        state: `\`${view.prefix.custom ?? view.prefix.default}\`${view.prefix.custom ? '' : ' (default)'}`,
        command: '/settings prefix set',
      },
      {
        on: Boolean(view.jackpotRole.roleId),
        name: 'Jackpot role',
        state: view.jackpotRole.roleId ? `<@&${view.jackpotRole.roleId}>` : 'off',
        command: '/settings jackpot set',
      },
      {
        on: view.shopRoles.length > 0,
        name: 'Role shop',
        state: view.shopRoles.length > 0 ? count(view.shopRoles.length, 'role') : 'off',
        command: '/settings shop add',
      },
      {
        on: view.gameChannels?.length !== 0,
        name: 'Games',
        state:
          view.gameChannels === undefined
            ? 'every channel'
            : view.gameChannels.length === 0
              ? 'paused'
              : count(view.gameChannels.length, 'channel'),
        command: '/settings games add',
      },
      {
        on: view.aiChat.enabled,
        name: 'AI chat',
        state: !view.aiChat.enabled
          ? 'off'
          : view.aiChat.channels.length === 0
            ? 'every channel'
            : count(view.aiChat.channels.length, 'channel'),
        command: '/settings aichat set',
      },
      {
        on: Boolean(view.hallOfFame.channelId),
        name: 'Hall of Fame',
        state: view.hallOfFame.channelId
          ? `<#${view.hallOfFame.channelId}> at ${hallPeople(view.hallOfFame.threshold)}`
          : 'off',
        command: '/settings halloffame set',
      },
      {
        on: giveawaysState(view) !== 'defaults',
        name: 'Giveaways',
        state: giveawaysState(view),
        command: '/settings giveaways set',
      },
    ],
    problems: (view) => {
      const problems: string[] = [];
      if (view.jackpotRole.roleId && view.jackpotRole.problem) {
        problems.push(
          `Jackpot role <@&${view.jackpotRole.roleId}>: ${view.jackpotRole.problem}${cmd('/settings jackpot set')}`,
        );
      }
      const unsellable = view.shopRoles.filter(({ problem }) => problem);
      const [first] = unsellable;
      if (first) {
        problems.push(
          unsellable.length === 1
            ? `Shop role <@&${first.roleId}> can't be sold: ${first.problem}${cmd('/settings shop add')}`
            : `${unsellable.length} shop roles can't be sold: open **Games and community**`,
        );
      }
      if (view.gameChannels?.length === 0) {
        problems.push(`Games are paused: no channel is allowed${cmd('/settings games add')}`);
      }
      if (view.aiChat.enabled && !view.aiChat.available) {
        problems.push(
          `AI chat is on but this bot has no API key, so it never answers${cmd('/settings aichat set')}`,
        );
      }
      const bypass = view.aiChat.bypassRole;
      if (bypass?.problem) {
        problems.push(
          `AI chat bypass role <@&${bypass.roleId}>: ${bypass.problem}${cmd('/settings aichat bypass')}`,
        );
      }
      const hall = view.hallOfFame;
      if (hall.channelId && hall.problem) {
        problems.push(
          `Hall of Fame <#${hall.channelId}>: ${hall.problem}${cmd('/settings halloffame set')}`,
        );
      }
      if (hall.channelId && hall.allowed.length === 0) {
        problems.push(
          `Hall of Fame has no allowed channels, so nothing is posted${cmd('/settings halloffame allow')}`,
        );
      }
      const { giveaways } = view;
      if (giveaways.managerRoleId && giveaways.managerProblem) {
        problems.push(
          `Giveaway manager role <@&${giveaways.managerRoleId}>: ${giveaways.managerProblem}${cmd('/settings giveaways set')}`,
        );
      }
      if (giveaways.pingRoleId && giveaways.pingProblem) {
        problems.push(
          `Giveaway ping role <@&${giveaways.pingRoleId}>: ${giveaways.pingProblem}${cmd('/settings giveaways set')}`,
        );
      }
      return problems;
    },
    lines: (view, { listShown }) => {
      const hall = view.hallOfFame;
      const allowed =
        hall.allowed.length === 0
          ? 'none (nothing is posted)'
          : mentionList(hall.allowed, Math.min(hallAllowedShown, listShown), 'channel');
      const { roleId: jackpot, problem: jackpotProblem } = view.jackpotRole;
      return [
        `**Command prefix:** ${view.prefix.custom ? `\`${view.prefix.custom}\` (default \`${view.prefix.default}\`)` : `\`${view.prefix.default}\` (the default)`}${cmd('/settings prefix set')}`,
        `**Jackpot role:** ${jackpot ? `<@&${jackpot}>${warn(jackpotProblem)}` : 'not set (jackpots give no role)'}${cmd('/settings jackpot set')}`,
        ...shopRoleLines(view, listShown),
        `**Game channels:** ${gamesState(view, listShown)}`,
        '-# `/settings games add` or `remove` limits them; `/settings games reset` allows every channel.',
        `**AI chat:** ${view.aiChat.enabled ? `on in ${view.aiChat.channels.length === 0 ? 'every channel' : mentionList(view.aiChat.channels, listShown, 'channel')}` : 'off'}${warn(view.aiChat.enabled && !view.aiChat.available ? 'no API key is set' : undefined)}${cmd('/settings aichat set')}`,
        '-# `/settings aichat add` or `remove` limits it to channels; with none listed it answers in every channel.',
        `**AI chat instructions:** ${view.aiChat.promptLength > 0 ? `set (${view.aiChat.promptLength} characters)` : 'not set (the bot answers with its defaults only)'}${cmd('/settings aichat prompt')}`,
        `**AI chat bypass role:** ${view.aiChat.bypassRole ? `<@&${view.aiChat.bypassRole.roleId}> (answered in every channel)${warn(view.aiChat.bypassRole.problem)}` : 'not set'}${cmd('/settings aichat bypass')}`,
        `**AI chat reads recent messages:** ${view.aiChat.channelContext ? 'on (only for questions about the conversation)' : 'off'}${cmd('/settings aichat context')}`,
        `**AI chat looks up the server:** ${view.aiChat.serverInfo ? 'on' : 'off'}${cmd('/settings aichat serverinfo')}`,
        `**Hall of Fame:** ${hall.channelId ? `<#${hall.channelId}> · ${hallPeople(hall.threshold)}${warn(hall.problem)}` : `not set (threshold ${hallPeople(hall.threshold)})`}${cmd('/settings halloffame set')}`,
        `**Hall of Fame allowed channels:** ${allowed}${cmd('/settings halloffame allow')}`,
        hallGuide,
        ...giveawayLines(view, listShown),
      ];
    },
  },
  {
    id: 'tickets',
    label: 'Tickets',
    description: 'Ticket panels, their ticket types, transcripts and limits',
    features: ({ tickets: { panels, open } }) => [
      {
        on: panels.length > 0,
        name: 'Tickets',
        state:
          panels.length === 0
            ? 'off'
            : `${count(panels.length, 'panel')}, ${count(
                panels.reduce((sum, panel) => sum + panel.types.length, 0),
                'ticket type',
              )}, ${open.toLocaleString('en-US')} open`,
        command: '/tickets setup',
      },
    ],
    problems: ({ tickets: { problems } }) =>
      problems.length <= 2
        ? problems
        : [
            ...problems.slice(0, 1),
            `${count(problems.length - 1, 'more ticket problem')}: open **Tickets**`,
          ],
    lines: ({ tickets }, { compact, listShown }) => {
      const { panels, problems } = tickets;
      // A compact section keeps a few problems and the panels in view; the rest show as they're fixed.
      const problemsShown = compact ? Math.max(3, Math.min(listShown, 8)) : problems.length;
      const lines = problems.slice(0, problemsShown).map((problem) => `⚠️ ${problem}`);
      if (problems.length > problemsShown) {
        lines.push(`-# ⚠️ And ${count(problems.length - problemsShown, 'more problem')}.`);
      }
      if (panels.length === 0) {
        lines.push(
          `**Tickets:** off${cmd('/tickets setup')}`,
          '-# It posts a panel members open private tickets from, handled by a staff role you choose. The **Tickets** page of `/setup` can create one too.',
        );
      }
      const shown = compact ? panels.slice(0, listShown) : panels;
      for (const panel of shown) {
        lines.push(
          `**Panel ${staffText(panel.title)}:** <#${panel.channelId}> · ${panel.style} · ${count(panel.types.length, 'ticket type')}${cmd('/tickets panel edit')}`,
        );
        if (compact) continue;
        for (const type of panel.types) {
          lines.push(
            `- **${staffText(type.label)}:** ${ticketModeText[type.mode]} · ${type.staffRoleIds.length > 0 ? mentionList(type.staffRoleIds, type.staffRoleIds.length, 'role') : 'no staff role'} · ${type.questions > 0 ? count(type.questions, 'question') : 'no form'}`,
          );
        }
      }
      if (shown.length < panels.length) {
        lines.push(`-# And ${count(panels.length - shown.length, 'more panel')}.`);
      }
      if (compact && panels.length > 0) {
        const types = panels.flatMap((panel) => panel.types);
        const threads = types.filter((type) => type.mode === 'thread').length;
        const roles = [...new Set(types.flatMap((type) => type.staffRoleIds))];
        lines.push(
          `**Ticket types:** ${count(types.length, 'ticket type')}: ${threads.toLocaleString('en-US')} in private threads, ${(types.length - threads).toLocaleString('en-US')} in private channels`,
          `**Staff roles:** ${roles.length > 0 ? mentionList(roles, listShown, 'role') : 'none'}`,
        );
      }
      if (panels.length > 0) {
        lines.push(
          '-# `/tickets category add`, `edit` or `role-add` change the ticket types and who handles them; `/tickets question add` gives one a form. `/tickets panel list` shows every panel.',
        );
      }
      lines.push(
        `**Transcripts:** ${tickets.transcriptChannelId ? `<#${tickets.transcriptChannelId}>` : 'off (closed tickets leave no transcript)'}${cmd('/tickets config transcripts')}`,
        `**Open tickets per member:** ${tickets.maxOpen.toLocaleString('en-US')}${cmd('/tickets config limit')}`,
        `**Auto-close:** ${tickets.autoCloseHours ? `after ${count(tickets.autoCloseHours, 'hour')} without a message` : 'off'}${cmd('/tickets config autoclose')}`,
        `**Open tickets:** ${tickets.open.toLocaleString('en-US')}`,
      );
      return lines;
    },
  },
];

const layouts: Layout[] = [
  { compact: false, listShown: Number.POSITIVE_INFINITY },
  { compact: true, listShown: Number.POSITIVE_INFINITY },
  { compact: true, listShown: 10 },
  { compact: true, listShown: 5 },
  { compact: true, listShown: 0 },
];

/** The fullest layout that fits; the last one fits any configuration within the list limits. */
function fitLayout(render: (layout: Layout) => string): string {
  let text = '';
  for (const layout of layouts) {
    text = render(layout);
    if (text.length <= maxLength) return text;
  }
  return `${text.slice(0, maxLength - 1).replace(/\p{Surrogate}$/u, '')}…`;
}

/** Whether nothing that needs a channel or role is set up yet. */
function unconfigured(view: SettingsView): boolean {
  return (
    logOrder.every((kind) => !view.logs[kind].channelId) &&
    !view.honeypot.channelId &&
    !view.gate.channelId &&
    view.gate.minAgeDays === 0 &&
    !view.hallOfFame.channelId &&
    view.autoRoles.member.length + view.autoRoles.bot.length + view.alwaysRoles.length === 0 &&
    view.rolePanels.length === 0 &&
    view.tickets.panels.length === 0
  );
}

/** The short overview: problems first, then one on or off line per feature. */
export function settingsOverviewText(view: SettingsView): string {
  const lines = ['## Settings'];
  if (unconfigured(view)) {
    lines.push(
      '**Start here:** run `/settings logs set type:all` with a staff-only channel, so you can see what the bot does and what changes.',
    );
  }
  const problems = settingsSections.flatMap((section) => section.problems(view));
  if (problems.length > 0) {
    lines.push('### Needs attention');
    lines.push(...problems.slice(0, problemsShown).map((problem) => `⚠️ ${problem}`));
    if (problems.length > problemsShown) {
      lines.push(`-# And ${problems.length - problemsShown} more in the sections below.`);
    }
  }
  lines.push('### Features');
  for (const section of settingsSections) {
    for (const { on, name, state, command } of section.features(view)) {
      lines.push(`${on ? '🟢' : '⚪'} **${name}:** ${state}${cmd(command)}`);
    }
  }
  lines.push('-# Open a section below for the details.');
  return fitLayout(() => lines.join('\n'));
}

export function settingsSectionText(
  view: SettingsView,
  section: Exclude<SettingsSection, 'overview'>,
): string {
  const spec = settingsSections.find(({ id }) => id === section);
  if (!spec) return settingsOverviewText(view);
  return fitLayout((layout) =>
    [`## Settings · ${spec.label}`, ...spec.lines(view, layout)].join('\n'),
  );
}

function sectionMenu(current: SettingsSection) {
  const options = [
    { id: 'overview' as const, label: 'Overview', description: 'Every feature, problems first' },
    ...settingsSections,
  ].map(({ id, label, description }) =>
    new StringSelectMenuOptionBuilder()
      .setValue(id)
      .setLabel(label)
      .setDescription(description)
      .setDefault(id === current),
  );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(encodeSettingsSectionId())
      .setPlaceholder('Open a section')
      .addOptions(options),
  );
}

/** The `/settings show` card for a section (or the overview), with the menu to open another. */
export function settingsCard(
  view: SettingsView,
  section: SettingsSection = 'overview',
): ContainerBuilder {
  const text =
    section === 'overview' ? settingsOverviewText(view) : settingsSectionText(view, section);
  const problems = settingsSections.some((spec) => spec.problems(view).length > 0);
  return card(problems ? accents.gold : accents.brand, text).addActionRowComponents(
    sectionMenu(section),
  );
}
