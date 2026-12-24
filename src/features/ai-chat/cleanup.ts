import type { ChannelCleanup, RoleCleanup } from '../settings/cleanup.js';
import { clearAiChatBypassRoleIf, removeAiChatChannelEverywhere } from './store.js';

/** A deleted channel leaves every server's AI chat channel list. */
export const aiChatChannelCleanup: ChannelCleanup = {
  name: 'ai-chat channels',
  columns: ['guild_ai_chat_channels.channel_id'],
  run: (tx, channel) =>
    removeAiChatChannelEverywhere(tx, channel.id).map((guildId) => ({
      guildId,
      setting: 'ai_chat_channel',
      detail:
        'An AI chat channel was deleted. If it was the last one listed, AI chat now answers in every channel while it is on.',
    })),
};

/** A deleted role stops being the AI chat bypass role. */
export const aiChatRoleCleanup: RoleCleanup = {
  name: 'ai-chat bypass role',
  columns: ['guild_settings.ai_chat_bypass_role_id'],
  run: (db, role, now) =>
    clearAiChatBypassRoleIf(db, role.guildId, role.id, now)
      ? [
          {
            guildId: role.guildId,
            setting: 'ai_chat_bypass_role',
            detail: 'role was deleted (AI chat answers only in its listed channels again)',
          },
        ]
      : [],
};
