import { logKinds } from '../logs/config.js';
import type { LogRoute } from '../settings/log-settings.js';

export const setupRoutes = ['all', ...logKinds] as const;
export const setupGroups = ['moderation', 'protection', 'members', 'community'] as const;
export const setupPages = ['logs', 'messages', ...setupGroups, 'done'] as const;
export type SetupGroup = (typeof setupGroups)[number];
export type SetupPage = (typeof setupPages)[number];

export interface SetupOrigin {
  actorId: string;
  originId: string;
}

export type SetupAction =
  | { kind: 'page'; page: SetupPage }
  | { kind: 'channel'; route: LogRoute }
  | { kind: 'apply'; route: LogRoute; channelId: string }
  | { kind: 'route' | 'mode' | 'group' };

export const setupSnowflake = /^\d{1,20}$/;

export interface SetupControl extends SetupOrigin {
  action: SetupAction;
}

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
    default:
      return prefix;
  }
}

/** Ignore unknown versions, unsupported actions and extra fields. */
export function decodeSetupId(id: string): SetupControl | undefined {
  if (!id.startsWith('su:1:')) return;
  const [, , actorId, originId, kind, arg, channelId, ...extra] = id.split(':');
  if (
    !actorId ||
    !originId ||
    !setupSnowflake.test(actorId) ||
    !setupSnowflake.test(originId) ||
    extra.length
  )
    return;
  const origin = { actorId, originId };
  if (kind === 'page' && channelId === undefined) {
    const page = setupPages.find((value) => value === arg);
    if (page) return { ...origin, action: { kind, page } };
  } else if (kind === 'channel' || kind === 'apply') {
    const route = setupRoutes.find((value) => value === arg);
    if (!route) return;
    if (kind === 'channel' && channelId === undefined)
      return { ...origin, action: { kind, route } };
    if (kind === 'apply' && channelId && setupSnowflake.test(channelId)) {
      return { ...origin, action: { kind, route, channelId } };
    }
  } else if ((kind === 'route' || kind === 'mode' || kind === 'group') && arg === undefined) {
    return { ...origin, action: { kind } };
  }
}
