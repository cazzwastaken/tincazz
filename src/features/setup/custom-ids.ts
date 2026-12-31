import { type TicketMode, ticketModes } from '../../db/schema.js';
import { logKinds } from '../logs/config.js';
import type { LogRoute } from '../settings/log-settings.js';

export const setupRoutes = ['all', ...logKinds] as const;
export const setupGroups = ['moderation', 'protection', 'members', 'community', 'tickets'] as const;
export const setupPages = ['quick', 'logs', 'messages', ...setupGroups, 'done'] as const;
export type SetupGroup = (typeof setupGroups)[number];
export type SetupPage = (typeof setupPages)[number];

export interface SetupOrigin {
  actorId: string;
  originId: string;
}

/** The tickets page's quick start: the panel's channel, its staff role and where tickets open. */
export interface TicketsDraft {
  mode: TicketMode;
  channelId?: string;
  roleId?: string;
}

/** The moderation page's ban appeals: their channel and the role each new appeal pings. */
export interface AppealsDraft {
  channelId?: string;
  roleId?: string;
}

/** What the quick page can turn on, in the order it lists them. */
export const quickFeatures = ['ai', 'lookups', 'logs', 'joins', 'deleted'] as const;
export type QuickFeature = (typeof quickFeatures)[number];
export const quickPresets = ['friends', 'community', 'creator', 'support'] as const;
export type QuickPreset = (typeof quickPresets)[number];

/** The quick page's choices: the kind of server, what to turn on and where. */
export interface QuickDraft {
  preset?: QuickPreset;
  features: QuickFeature[];
  /** None: the log channel in use, or a new one. */
  logChannelId?: string;
  /** None: every channel. */
  aiChannelId?: string;
}

/** The welcome's controls. Anyone may press them on a public card, so they carry no choices. */
export const welcomeControls = {
  use: 'wel:1:use',
  quick: 'wel:1:quick',
  more: 'wel:1:more',
} as const;

export type SetupAction =
  | { kind: 'page'; page: SetupPage }
  | { kind: 'channel'; route: LogRoute }
  | { kind: 'apply'; route: LogRoute; channelId: string }
  | { kind: 'route' | 'mode' | 'group' }
  // The quick page's server kind, features, log channel and AI channel, then its Turn on button.
  | { kind: (typeof quickKinds)[number]; draft: QuickDraft }
  // The tickets page's channel, staff role and mode selects, then its Create button.
  | { kind: 'tkPanel' | 'tkStaff' | 'tkMode'; draft: TicketsDraft }
  | { kind: 'tkCreate'; draft: Required<TicketsDraft> }
  // The moderation page's appeals channel and ping role selects, then its button.
  | { kind: 'apChannel' | 'apPing'; draft: AppealsDraft }
  | { kind: 'apApply'; draft: AppealsDraft & { channelId: string } };

export type SetupKind = SetupAction['kind'];

/** The component each kind of control is, which the handler checks before decoding further. */
export const setupControls = {
  page: 'button',
  apply: 'button',
  tkCreate: 'button',
  apApply: 'button',
  qkGo: 'button',
  channel: 'channel',
  tkPanel: 'channel',
  apChannel: 'channel',
  qkLog: 'channel',
  qkAi: 'channel',
  tkStaff: 'role',
  apPing: 'role',
  route: 'string',
  mode: 'string',
  group: 'string',
  tkMode: 'string',
  qkUse: 'string',
  qkPick: 'string',
} as const satisfies Record<SetupKind, 'button' | 'channel' | 'role' | 'string'>;

export const setupSnowflake = /^\d{1,20}$/;

export interface SetupControl extends SetupOrigin {
  action: SetupAction;
}

/** One letter per ticket mode, so a full tickets draft fits in a custom ID. */
const modeCodes = { thread: 't', channel: 'c' } as const satisfies Record<TicketMode, string>;

/** One letter per server kind and one base 32 digit for the features, for the same reason. */
const presetCodes = {
  friends: 'f',
  community: 'c',
  creator: 'r',
  support: 's',
} as const satisfies Record<QuickPreset, string>;

const quickKinds = ['qkUse', 'qkPick', 'qkLog', 'qkAi', 'qkGo'] as const;
const ticketKinds = ['tkPanel', 'tkStaff', 'tkMode', 'tkCreate'] as const;
const appealKinds = ['apChannel', 'apPing', 'apApply'] as const;

/** Drafts live only on the private card, not in server settings or a session store. */
export function encodeSetupId({ actorId, originId }: SetupOrigin, action: SetupAction): string {
  const prefix = `su:1:${actorId}:${originId}:${action.kind}`;
  switch (action.kind) {
    case 'page':
      return `${prefix}:${action.page}`;
    case 'channel':
      return `${prefix}:${action.route}`;
    case 'apply':
      return `${prefix}:${action.route}:${action.channelId}`;
    case 'tkPanel':
    case 'tkStaff':
    case 'tkMode':
    case 'tkCreate': {
      const { mode, channelId = '', roleId = '' } = action.draft;
      return `${prefix}:${modeCodes[mode]}:${channelId}:${roleId}`;
    }
    case 'apChannel':
    case 'apPing':
    case 'apApply': {
      const { channelId = '', roleId = '' } = action.draft;
      return `${prefix}:${channelId}:${roleId}`;
    }
    case 'qkUse':
    case 'qkPick':
    case 'qkLog':
    case 'qkAi':
    case 'qkGo': {
      const { preset, features, logChannelId = '', aiChannelId = '' } = action.draft;
      const mask = quickFeatures.reduce(
        (bits, feature, i) => (features.includes(feature) ? bits | (1 << i) : bits),
        0,
      );
      return `${prefix}:${preset ? presetCodes[preset] : ''}:${mask.toString(32)}:${logChannelId}:${aiChannelId}`;
    }
    default:
      return prefix;
  }
}

/** A draft's optional ID: empty for none, undefined when it is not a snowflake. */
function optionalId(value: string | undefined): { id?: string } | undefined {
  if (value === '') return {};
  if (value !== undefined && setupSnowflake.test(value)) return { id: value };
}

/** The draft fields of a channel and a role, leaving out the ones not chosen. */
function chosen(channel: { id?: string }, role: { id?: string }) {
  return {
    ...(channel.id ? { channelId: channel.id } : {}),
    ...(role.id ? { roleId: role.id } : {}),
  };
}

function decodeTicketsAction(
  kind: (typeof ticketKinds)[number],
  [code, channelId, roleId, ...extra]: string[],
): SetupAction | undefined {
  const mode = ticketModes.find((value) => modeCodes[value] === code);
  const channel = optionalId(channelId);
  const role = optionalId(roleId);
  if (!mode || !channel || !role || extra.length) return;
  if (kind !== 'tkCreate') return { kind, draft: { mode, ...chosen(channel, role) } };
  if (channel.id && role.id) {
    return { kind, draft: { mode, channelId: channel.id, roleId: role.id } };
  }
}

function decodeAppealsAction(
  kind: (typeof appealKinds)[number],
  [channelId, roleId, ...extra]: string[],
): SetupAction | undefined {
  const channel = optionalId(channelId);
  const role = optionalId(roleId);
  if (!channel || !role || extra.length) return;
  if (kind !== 'apApply') return { kind, draft: chosen(channel, role) };
  if (channel.id) return { kind, draft: { channelId: channel.id, ...chosen({}, role) } };
}

function decodeQuickAction(
  kind: (typeof quickKinds)[number],
  [code, digit, logId, aiId, ...extra]: string[],
): SetupAction | undefined {
  const preset = quickPresets.find((value) => presetCodes[value] === code);
  const log = optionalId(logId);
  const ai = optionalId(aiId);
  if ((!preset && code !== '') || !digit || !/^[0-9a-v]$/.test(digit)) return;
  if (!log || !ai || extra.length) return;
  const mask = Number.parseInt(digit, 32);
  return {
    kind,
    draft: {
      ...(preset ? { preset } : {}),
      features: quickFeatures.filter((_, i) => mask & (1 << i)),
      ...(log.id ? { logChannelId: log.id } : {}),
      ...(ai.id ? { aiChannelId: ai.id } : {}),
    },
  };
}

/** The logs, message logging and navigation controls. */
function decodeLogsAction(
  kind: string | undefined,
  [arg, channelId, ...extra]: string[],
): SetupAction | undefined {
  if (extra.length) return;
  if (kind === 'page' && channelId === undefined) {
    const page = setupPages.find((value) => value === arg);
    if (page) return { kind, page };
  } else if (kind === 'channel' || kind === 'apply') {
    const route = setupRoutes.find((value) => value === arg);
    if (!route) return;
    if (kind === 'channel' && channelId === undefined) return { kind, route };
    if (kind === 'apply' && channelId && setupSnowflake.test(channelId)) {
      return { kind, route, channelId };
    }
  } else if ((kind === 'route' || kind === 'mode' || kind === 'group') && arg === undefined) {
    return { kind };
  }
}

/** Ignore unknown versions, unsupported actions and extra fields. */
export function decodeSetupId(id: string): SetupControl | undefined {
  if (!id.startsWith('su:1:')) return;
  const [, , actorId, originId, kind, ...args] = id.split(':');
  if (!actorId || !originId || !setupSnowflake.test(actorId) || !setupSnowflake.test(originId))
    return;
  const origin = { actorId, originId };
  const ticketKind = ticketKinds.find((value) => value === kind);
  const appealKind = appealKinds.find((value) => value === kind);
  const quickKind = quickKinds.find((value) => value === kind);
  const action = quickKind
    ? decodeQuickAction(quickKind, args)
    : ticketKind
      ? decodeTicketsAction(ticketKind, args)
      : appealKind
        ? decodeAppealsAction(appealKind, args)
        : decodeLogsAction(kind, args);
  return action ? { ...origin, action } : undefined;
}
