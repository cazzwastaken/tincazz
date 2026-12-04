import type { ContainerBuilder } from 'discord.js';
import type { AutoRoleTarget } from '../../db/schema.js';
import type { LogKind } from '../logs/config.js';
import { accents, card } from '../ui/index.js';
import type { MessageLogsMode } from './store.js';

export const settingsNeedsManageServer =
  'You need the Manage Server permission to use `/settings`.';

export const logChannelAlreadySet = (kind: LogKind, id: string) =>
  `<#${id}> is already the ${kind} log channel.`;

export interface SettingsView {
  autoRoles: Record<AutoRoleTarget, { roleId: string; problem?: string }[]>;
  alwaysRoles: { roleId: string; problem?: string }[];
  logs: Record<LogKind, { channelId?: string; problem?: string }>;
  messageLogsMode: MessageLogsMode;
  /** Undefined means unrestricted; an empty allowlist means games are paused. */
  gameChannels: string[] | undefined;
  honeypot: { channelId?: string; kicks: number; problem?: string };
  jackpotRole: { roleId?: string; problem?: string };
  hallOfFame: { channelId?: string; threshold: number; exempt: string[]; problem?: string };
}

/** Discord's limit for the text of one message. */
const maxLength = 4000;

/** Exempt channels listed on the card before it says how many more there are. */
const exemptShown = 15;

const footnotes = [
  '-# The Hall of Fame always skips private threads, age-restricted channels (unless the hall is too), channels that someone who can see the hall cannot see, that hide from someone with a View Channel deny that the hall lacks, or that deny a role while the hall allows another role by overwrite (the check compares channel permissions and errs on the side of refusing, exempt a channel to be sure), bots, webhooks and system messages.',
  '-# It only looks at who can open a channel (View Channel): exempt channels that limit who can read old messages (a Read Message History deny) and the text chats of voice and stage channels.',
];

interface Layout {
  compact: boolean;
  channelsShown: number;
}

const warn = (problem?: string) => (problem ? ` ⚠️ ${problem}` : '');

function channelList(ids: string[], shown: number): string {
  const listed = ids
    .slice(0, shown)
    .map((id) => `<#${id}>`)
    .join(', ');
  const more = ids.length - Math.min(shown, ids.length);
  if (more === 0) return listed;
  return listed ? `${listed} and ${more} more` : `${more} channels`;
}

function settingsText(view: SettingsView, { compact, channelsShown }: Layout): string {
  // Compact: role warnings are numbered, and each distinct one is written out once below.
  const legend: string[] = [];
  const roleWarn = (problem?: string) => {
    if (!compact || !problem) return warn(problem);
    if (!legend.includes(problem)) legend.push(problem);
    return ` ⚠️${legend.indexOf(problem) + 1}`;
  };
  const roleList = (entries: SettingsView['alwaysRoles']) =>
    entries.length === 0
      ? 'none'
      : entries.map((r) => `<@&${r.roleId}>${roleWarn(r.problem)}`).join(', ');
  const roles = (target: AutoRoleTarget) => roleList(view.autoRoles[target]);
  const log = (kind: LogKind) => {
    const { channelId, problem } = view.logs[kind];
    return channelId ? `<#${channelId}>${warn(problem)}` : 'not set';
  };
  const { channelId: pot, kicks, problem: potProblem } = view.honeypot;
  const { roleId: jackpotRole, problem: jackpotProblem } = view.jackpotRole;
  const allowed = view.gameChannels;
  let games = 'all channels';
  if (allowed) {
    games =
      allowed.length === 0
        ? 'none (games are paused; allow a channel or use `/settings games reset`)'
        : channelList(allowed, channelsShown);
  }
  const hall = view.hallOfFame;
  const people = `${hall.threshold.toLocaleString('en-US')} ${hall.threshold === 1 ? 'person' : 'people'}`;
  const exempt =
    hall.exempt.length === 0
      ? 'none'
      : channelList(hall.exempt, Math.min(exemptShown, channelsShown));
  const lines = [
    '## Settings',
    `**Auto-roles (members):** ${roles('member')}`,
    `**Auto-roles (bots):** ${roles('bot')}`,
    `**Always-roles:** ${roleList(view.alwaysRoles)}`,
    `**Economy log:** ${log('economy')}`,
    `**Mod log:** ${log('mod')}`,
    `**Config log:** ${log('config')}`,
    `**Message logs:** ${view.messageLogsMode}${view.messageLogsMode !== 'off' && !view.logs.mod.channelId ? ' (no mod log set)' : ''}`,
    `**Jackpot role:** ${jackpotRole ? `<@&${jackpotRole}>${roleWarn(jackpotProblem)}` : 'not set (jackpots give no role)'}`,
    `**Game channels:** ${games}`,
    `**Honeypot:** ${pot ? `<#${pot}> · ${kicks.toLocaleString('en-US')} ${kicks === 1 ? 'kick' : 'kicks'}${warn(potProblem)}` : 'not set'}`,
    `**Hall of Fame:** ${hall.channelId ? `<#${hall.channelId}> · ${people}${warn(hall.problem)}` : `not set (threshold ${people})`}`,
    `**Hall of Fame exempt:** ${exempt}`,
  ];
  // After the lines above, which fill the legend.
  if (legend.length > 0) {
    lines.push(`**Role warnings:** ${legend.map((text, i) => `⚠️${i + 1} ${text}`).join(' · ')}`);
  }
  return [...lines, ...footnotes].join('\n');
}

export function settingsCard(view: SettingsView): ContainerBuilder {
  // The fullest layout that fits. The last one fits any configuration within the list limits.
  let text = settingsText(view, { compact: false, channelsShown: Number.POSITIVE_INFINITY });
  for (const channelsShown of [Number.POSITIVE_INFINITY, 10, 5, 0]) {
    if (text.length <= maxLength) break;
    text = settingsText(view, { compact: true, channelsShown });
  }
  return card(accents.brand, text);
}
