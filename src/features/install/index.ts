import { ApplicationIntegrationType, InteractionContextType } from 'discord.js';

export * from './guard.js';
export * from './permissions.js';

// Every command and context menu sets both fields from one of these, so enabling User Install
// in the Developer Portal cannot expose a server command by default.

/** Utilities: also installable on a user account, so they work in DMs and any server. */
export const everywhere = {
  integrationTypes: [
    ApplicationIntegrationType.GuildInstall,
    ApplicationIntegrationType.UserInstall,
  ],
  contexts: [
    InteractionContextType.Guild,
    InteractionContextType.BotDM,
    InteractionContextType.PrivateChannel,
  ],
};

/** Everything else: needs the bot in the server. */
export const serverOnly = {
  integrationTypes: [ApplicationIntegrationType.GuildInstall],
  contexts: [InteractionContextType.Guild],
};
