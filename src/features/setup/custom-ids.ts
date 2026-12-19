import { type TicketMode, ticketModes } from '../../db/schema.js';
import { logKinds } from '../logs/config.js';
import type { LogRoute } from '../settings/log-settings.js';

export const setupRoutes = ['all', ...logKinds] as const;
export const setupGroups = ['moderation', 'protection', 'members', 'community', 'tickets'] as const;
export const setupPages = ['logs', 'messages', ...setupGroups, 'done'] as const;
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

export type SetupAction =
  | { kind: 'page'; page: SetupPage }
  | { kind: 'channel'; route: LogRoute }
  | { kind: 'apply'; route: LogRoute; channelId: string }
  | { kind: 'route' | 'mode' | 'group' }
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
  channel: 'channel',
  tkPanel: 'channel',
  apChannel: 'channel',
  tkStaff: 'role',
  apPing: 'role',
  route: 'string',
  mode: 'string',
  group: 'string',
  tkMode: 'string',
} as const satisfies Record<SetupKind, 'button' | 'channel' | 'role' | 'string'>;

export const setupSnowflake = /^\d{1,20}$/;

export interface SetupControl extends SetupOrigin {
  action: SetupAction;
}

/** One letter per ticket mode, so a full tickets draft fits in a custom ID. */
const modeCodes = { thread: 't', channel: 'c' } as const satisfies Record<TicketMode, string>;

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
  const action = ticketKind
    ? decodeTicketsAction(ticketKind, args)
    : appealKind
      ? decodeAppealsAction(appealKind, args)
      : decodeLogsAction(kind, args);
  return action ? { ...origin, action } : undefined;
}
