import { Events, Listener } from '@sapphire/framework';
import type { Role } from 'discord.js';
import { clearAiChatBypassRoleIf } from '../features/ai-chat/store.js';
import { observeAntinukeProtection } from '../features/antinuke/index.js';
import { clearAppealsPingRoleIf } from '../features/appeals/store.js';
import {
  clearGatePanelsUsing,
  deleteGatePanel,
  gateClearedDetail,
} from '../features/gate/index.js';
import { clearGiveawayRole, type GiveawayRoleSetting } from '../features/giveaways/settings.js';
import { logConfig } from '../features/logs/send.js';
import { removeAlwaysRole } from '../features/roles/index.js';
import { clearJackpotRoleIf, removeRoleEverywhere } from '../features/settings/store.js';
import { ticketRoleDeleted } from '../features/tickets/index.js';

const giveawayCleared = {
  manager: {
    setting: 'giveaway_manager_role',
    detail: 'role was deleted (only staff with Manage Messages host giveaways)',
  },
  ping: {
    setting: 'giveaway_ping_role',
    detail: 'role was deleted (new giveaways ping nobody unless the host picks a role)',
  },
  blocked: {
    setting: 'giveaway_blocked_role',
    detail: 'role was deleted (no longer blocked from giveaways)',
  },
} as const satisfies Record<GiveawayRoleSetting, { setting: string; detail: string }>;

const labels = {
  member: 'members',
  bot: 'bots',
  both: 'members and bots',
} as const;

export class RoleDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'RoleDelete', event: Events.GuildRoleDelete });
  }

  public override run(role: Role) {
    observeAntinukeProtection(role.guild);
    try {
      const { db } = this.container;
      if (clearJackpotRoleIf(db, role.guild.id, role.id, Date.now())) {
        void logConfig(role.guild.id, {
          type: 'setting_auto_cleared',
          setting: 'jackpot_role',
          id: role.id,
          detail: 'role was deleted (gamba jackpots no longer give a role)',
        });
      }
      if (clearAiChatBypassRoleIf(db, role.guild.id, role.id, Date.now())) {
        void logConfig(role.guild.id, {
          type: 'setting_auto_cleared',
          setting: 'ai_chat_bypass_role',
          id: role.id,
          detail: 'role was deleted (AI chat answers only in its listed channels again)',
        });
      }
      if (clearAppealsPingRoleIf(db, role.guild.id, role.id, Date.now())) {
        void logConfig(role.guild.id, {
          type: 'setting_auto_cleared',
          setting: 'appeals_ping_role',
          id: role.id,
          detail: 'role was deleted (new ban appeals ping nobody)',
        });
      }
      if (removeAlwaysRole(db, role.guild.id, role.id)) {
        void logConfig(role.guild.id, {
          type: 'setting_auto_cleared',
          setting: 'always_role',
          id: role.id,
          detail: 'role was deleted (no longer an always-role)',
        });
      }
      for (const { previous } of clearGatePanelsUsing(
        db,
        { guildId: role.guild.id, roleId: role.id },
        Date.now(),
      )) {
        // The panel's button would only refuse now.
        if (previous.channelId && previous.messageId) {
          void deleteGatePanel(previous.channelId, previous.messageId);
        }
        void logConfig(role.guild.id, {
          type: 'setting_auto_cleared',
          setting: 'join_gate',
          id: role.id,
          detail: gateClearedDetail('role', previous),
        });
      }
      for (const cleared of clearGiveawayRole(db, role.guild.id, role.id, Date.now())) {
        void logConfig(role.guild.id, {
          type: 'setting_auto_cleared',
          ...giveawayCleared[cleared],
          id: role.id,
        });
      }
      ticketRoleDeleted(db, role.guild.id, role.id);
      const removed = removeRoleEverywhere(db, role.guild.id, role.id);
      if (removed.length === 0) return;
      const label = removed.length > 1 ? labels.both : labels[removed[0] as 'member' | 'bot'];
      void logConfig(role.guild.id, {
        type: 'setting_auto_cleared',
        setting: 'autorole',
        id: role.id,
        detail: `role was deleted (removed from ${label})`,
      });
    } catch (error) {
      this.container.logger.error(`role delete cleanup failed for ${role.id}`, error);
    }
  }
}
