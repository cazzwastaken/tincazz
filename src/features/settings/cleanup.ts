import type { Db, DbOrTx } from '../../db/index.js';
import { aiChatChannelCleanup, aiChatRoleCleanup } from '../ai-chat/cleanup.js';
import { appealsChannelCleanup, appealsRoleCleanup } from '../appeals/cleanup.js';
import { gateChannelCleanup, gateRoleCleanup } from '../gate/cleanup.js';
import { giveawayRoleCleanup } from '../giveaways/cleanup.js';
import { hallAllowedCleanup, hallChannelCleanup } from '../halloffame/cleanup.js';
import { honeypotChannelCleanup } from '../honeypot/cleanup.js';
import type { ConfigEvent, LogKind } from '../logs/index.js';
import { logConfig } from '../logs/send.js';
import { forgetChannelLock } from '../moderation/channel-locks.js';
import { rolePanelChannelCleanup, rolePanelRoleCleanup } from '../role-panels/cleanup.js';
import { removeAlwaysRole } from '../roles/store.js';
import { shopRoleCleanup } from '../shop/cleanup.js';
import {
  ticketChannelDeleted,
  ticketRoleDeleted,
  ticketThreadParentDeleted,
} from '../tickets/lifecycle.js';
import { removeGameChannelEverywhere } from './game-channels.js';
import { clearChannelEverywhere, clearJackpotRoleIf, removeRoleEverywhere } from './store.js';

/**
 * What the bot does to its stored settings when a channel or a role is deleted in Discord. The
 * `channel-delete` and `role-delete` listeners only walk these lists, so a feature that stores a
 * channel or role ID adds its cleanup here (see this folder's AGENTS.md);
 * `test/settings-cleanup.test.ts` fails for a channel or role column that no cleanup names.
 */

type AutoCleared = Extract<ConfigEvent, { type: 'setting_auto_cleared' }>;

/** One `setting_auto_cleared` line for a server's config log, or a line for the process log. */
export type CleanupNotice =
  | {
      guildId: string;
      setting: AutoCleared['setting'];
      /** A function is called after the cleanup's writes are committed. */
      detail: string | ((db: Db) => string);
    }
  | { guildId: string; processLog: string };

export interface DeletedChannel {
  id: string;
  /** Undefined for a DM channel. */
  guildId: string | undefined;
  /** Whether it could hold threads (so thread tickets under it lost their parent). */
  hasThreads: boolean;
}

export interface DeletedRole {
  id: string;
  guildId: string;
}

interface Cleanup {
  name: string;
  /** The `table.column`s (SQL names) holding the IDs this cleanup clears. */
  columns: readonly string[];
}

/** Runs inside the one transaction a channel delete gets; must not touch Discord. */
export interface ChannelCleanup extends Cleanup {
  run(tx: DbOrTx, channel: DeletedChannel, now: number): CleanupNotice[];
}

/** Runs after that transaction committed, with its own transactions and its own log lines. */
export interface ChannelFollowUp extends Cleanup {
  run(db: Db, channel: DeletedChannel, now: number): void;
}

/** Runs on its own (no shared transaction); its notices are sent before the next one runs. */
export interface RoleCleanup extends Cleanup {
  run(db: Db, role: DeletedRole, now: number): CleanupNotice[];
}

const channelLockCleanup: ChannelCleanup = {
  name: 'channel locks',
  columns: ['moderation_channel_locks.channel_id'],
  run: (tx, channel) => {
    if (channel.guildId !== undefined) forgetChannelLock(tx, channel.guildId, channel.id);
    return [];
  },
};

const gameChannelCleanup: ChannelCleanup = {
  name: 'game channels',
  columns: ['guild_game_channels.channel_id'],
  run: (tx, channel) =>
    removeGameChannelEverywhere(tx, channel.id).map(({ guildId, paused }) => ({
      guildId,
      setting: 'game_channel',
      detail: paused
        ? 'The last allowed channel was deleted. Games are paused until you add one with `/settings games add` or use `/settings games reset`.'
        : 'A game channel was deleted.',
    })),
};

const logChannelCleanup: ChannelCleanup = {
  name: 'log channels',
  columns: [
    'guild_settings.economy_log_channel_id',
    'guild_settings.mod_log_channel_id',
    'guild_settings.config_log_channel_id',
  ],
  run: (tx, channel, now) => {
    const routes = new Map<string, LogKind[]>();
    for (const { guildId, kind } of clearChannelEverywhere(tx, channel.id, now)) {
      const kinds = routes.get(guildId);
      if (kinds) kinds.push(kind);
      else routes.set(guildId, [kind]);
    }
    return [...routes].map(
      ([guildId, kinds]): CleanupNotice =>
        // The config log itself is gone, so there is nowhere to post the notice.
        kinds.includes('config')
          ? { guildId, processLog: `Config log channel ${channel.id} was deleted in ${guildId}` }
          : {
              guildId,
              setting: 'log_channel',
              detail: `Cleared the ${kinds.join(' and ')} ${kinds.length === 1 ? 'log route' : 'log routes'}.`,
            },
    );
  },
};

/**
 * In this order, in one transaction; the notices are sent in the same order once it committed.
 */
export const channelCleanups: readonly ChannelCleanup[] = [
  channelLockCleanup,
  gameChannelCleanup,
  aiChatChannelCleanup,
  logChannelCleanup,
  honeypotChannelCleanup,
  hallChannelCleanup,
  gateChannelCleanup,
  appealsChannelCleanup,
  hallAllowedCleanup,
  rolePanelChannelCleanup,
];

/** After the transaction and its notices, in this order. Tickets log their own notices. */
export const channelFollowUps: readonly ChannelFollowUp[] = [
  {
    name: 'ticket panels, transcripts, parents and tickets',
    columns: [
      'ticket_panels.channel_id',
      'guild_settings.ticket_transcript_channel_id',
      'ticket_categories.parent_id',
      'tickets.channel_id',
    ],
    run: (db, channel, now) => ticketChannelDeleted(db, channel.id, now),
  },
  {
    name: 'thread tickets under a deleted parent',
    columns: ['tickets.channel_id'],
    run: (db, channel, now) => {
      if (channel.hasThreads && channel.guildId !== undefined) {
        ticketThreadParentDeleted(db, channel.guildId, now);
      }
    },
  },
];

const jackpotRoleCleanup: RoleCleanup = {
  name: 'jackpot role',
  columns: ['guild_settings.gamba_jackpot_role_id'],
  run: (db, role, now) =>
    clearJackpotRoleIf(db, role.guildId, role.id, now)
      ? [
          {
            guildId: role.guildId,
            setting: 'jackpot_role',
            detail: 'role was deleted (gamba jackpots no longer give a role)',
          },
        ]
      : [],
};

const alwaysRoleCleanup: RoleCleanup = {
  name: 'always-roles',
  columns: ['guild_always_roles.role_id'],
  run: (db, role) =>
    removeAlwaysRole(db, role.guildId, role.id)
      ? [
          {
            guildId: role.guildId,
            setting: 'always_role',
            detail: 'role was deleted (no longer an always-role)',
          },
        ]
      : [],
};

/** Logs its own notice, naming the ticket types the role staffed. */
const ticketRoleCleanup: RoleCleanup = {
  name: 'ticket staff roles',
  columns: ['ticket_staff_roles.role_id'],
  run: (db, role) => {
    ticketRoleDeleted(db, role.guildId, role.id);
    return [];
  },
};

const autoRoleLabels = { member: 'members', bot: 'bots', both: 'members and bots' } as const;

const autoRoleCleanup: RoleCleanup = {
  name: 'auto-roles',
  columns: ['guild_auto_roles.role_id'],
  run: (db, role) => {
    const removed = removeRoleEverywhere(db, role.guildId, role.id);
    if (removed.length === 0) return [];
    const label =
      removed.length > 1 ? autoRoleLabels.both : autoRoleLabels[removed[0] as 'member' | 'bot'];
    return [
      {
        guildId: role.guildId,
        setting: 'autorole',
        detail: `role was deleted (removed from ${label})`,
      },
    ];
  },
};

/** In this order, each on its own: a cleanup that throws leaves the earlier ones done and logged. */
export const roleCleanups: readonly RoleCleanup[] = [
  jackpotRoleCleanup,
  aiChatRoleCleanup,
  appealsRoleCleanup,
  alwaysRoleCleanup,
  gateRoleCleanup,
  giveawayRoleCleanup,
  ticketRoleCleanup,
  rolePanelRoleCleanup,
  autoRoleCleanup,
  shopRoleCleanup,
];

/**
 * Sends each notice in order: to the server's config log (fire-and-forget), or to the process log.
 * `id` is the deleted channel or role.
 */
export function sendCleanupNotices(
  db: Db,
  logger: { info(message: string): void },
  id: string,
  notices: readonly CleanupNotice[],
): void {
  for (const notice of notices) {
    if ('processLog' in notice) {
      logger.info(notice.processLog);
      continue;
    }
    const { guildId, setting, detail } = notice;
    void logConfig(guildId, {
      type: 'setting_auto_cleared',
      setting,
      id,
      detail: typeof detail === 'string' ? detail : detail(db),
    });
  }
}
