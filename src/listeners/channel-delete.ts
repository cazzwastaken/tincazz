import { Events, Listener } from '@sapphire/framework';
import type { DMChannel, NonThreadGuildBasedChannel } from 'discord.js';
import { removeAiChatChannelEverywhere } from '../features/ai-chat/store.js';
import {
  appealsDeletedDetail,
  clearAppealsChannelEverywhere,
  countOpenAppeals,
} from '../features/appeals/index.js';
import { clearGatePanelsUsing, gateClearedDetail } from '../features/gate/index.js';
import {
  clearHallChannelEverywhere,
  hallAllowedChannels,
  hallSettings,
  removeAllowedEverywhere,
} from '../features/halloffame/index.js';
import { clearHoneypotChannelEverywhere } from '../features/honeypot/index.js';
import { type LogKind, logConfig } from '../features/logs/index.js';
import { forgetChannelLock } from '../features/moderation/index.js';
import { removeGameChannelEverywhere } from '../features/settings/game-channels.js';
import { clearChannelEverywhere } from '../features/settings/store.js';
import { ticketChannelDeleted, ticketThreadParentDeleted } from '../features/tickets/index.js';

export class ChannelDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ChannelDelete', event: Events.ChannelDelete });
  }

  public override run(channel: DMChannel | NonThreadGuildBasedChannel) {
    try {
      const { db } = this.container;
      const now = Date.now();
      const {
        removedGames,
        removedAiChat,
        clearedLogs,
        clearedHoneypots,
        clearedHalls,
        clearedAllowed,
        clearedGates,
        clearedAppeals,
      } = db.transaction((tx) => {
        if ('guild' in channel) forgetChannelLock(tx, channel.guild.id, channel.id);
        return {
          removedGames: removeGameChannelEverywhere(tx, channel.id),
          removedAiChat: removeAiChatChannelEverywhere(tx, channel.id),
          clearedLogs: clearChannelEverywhere(tx, channel.id, now),
          clearedHoneypots: clearHoneypotChannelEverywhere(tx, channel.id, now),
          // The runner removes the entries that pointed at it (raw event); the setting is cleared once, here.
          clearedHalls: clearHallChannelEverywhere(tx, channel.id, now),
          clearedAllowed: removeAllowedEverywhere(tx, channel.id),
          clearedGates: clearGatePanelsUsing(tx, { channelId: channel.id }, now),
          clearedAppeals: clearAppealsChannelEverywhere(tx, channel.id, now),
        };
      });
      for (const { guildId, paused } of removedGames) {
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'game_channel',
          id: channel.id,
          detail: paused
            ? 'The last allowed channel was deleted. Games are paused until you add one with `/settings games add` or use `/settings games reset`.'
            : 'A game channel was deleted.',
        });
      }
      for (const guildId of removedAiChat) {
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'ai_chat_channel',
          id: channel.id,
          detail:
            'An AI chat channel was deleted. If it was the last one listed, AI chat now answers in every channel while it is on.',
        });
      }
      const routes = new Map<string, LogKind[]>();
      for (const { guildId, kind } of clearedLogs) {
        const kinds = routes.get(guildId);
        if (kinds) kinds.push(kind);
        else routes.set(guildId, [kind]);
      }
      for (const [guildId, kinds] of routes) {
        if (kinds.includes('config')) {
          this.container.logger.info(`Config log channel ${channel.id} was deleted in ${guildId}`);
          continue;
        }
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'log_channel',
          id: channel.id,
          detail: `Cleared the ${kinds.join(' and ')} ${kinds.length === 1 ? 'log route' : 'log routes'}.`,
        });
      }
      for (const guildId of clearedHoneypots) {
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'honeypot',
          id: channel.id,
          detail: 'honeypot channel was deleted',
        });
      }
      for (const guildId of clearedHalls) {
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'hall_of_fame',
          id: channel.id,
          detail: 'Hall of Fame channel was deleted. Nothing is inducted until you pick a new one.',
        });
      }
      for (const { guildId, previous } of clearedGates) {
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'join_gate',
          id: channel.id,
          detail: gateClearedDetail('channel', previous),
        });
      }
      for (const guildId of clearedAppeals) {
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'appeals',
          id: channel.id,
          detail: appealsDeletedDetail(countOpenAppeals(db, guildId, channel.id)),
        });
      }
      for (const guildId of clearedAllowed) {
        const stopped =
          hallSettings(db, guildId).channelId !== undefined &&
          hallAllowedChannels(db, guildId).length === 0;
        void logConfig(guildId, {
          type: 'setting_auto_cleared',
          setting: 'hall_allowed',
          id: channel.id,
          detail: stopped
            ? 'The last channel the Hall of Fame could induct from was deleted. Nothing is inducted until you allow another with `/settings halloffame allow`.'
            : "A deleted channel or category was removed from the Hall of Fame's allowed channels.",
        });
      }
      ticketChannelDeleted(db, channel.id, now);
      if ('threads' in channel) ticketThreadParentDeleted(db, channel.guild.id, now);
    } catch (error) {
      this.container.logger.error(`channel delete cleanup failed for ${channel.id}`, error);
    }
  }
}
