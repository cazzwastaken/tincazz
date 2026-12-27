import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  aiChatTurns,
  antinukeQuarantineRoles,
  antinukeQuarantines,
  antinukeTrusted,
  departedGuilds,
  flips,
  giveawayBlocks,
  giveawayEntries,
  giveawayRoles,
  giveaways,
  giveawayWinners,
  guildAiChatChannels,
  guildAlwaysRoles,
  guildAutoRoles,
  guildGameChannels,
  guildHallAllowedChannels,
  guildSettings,
  hallOfFameEntries,
  jobRuns,
  ledger,
  moderationAppeals,
  moderationCaseEdits,
  moderationCases,
  moderationChannelLocks,
  moderationEscalationRules,
  moderationTempBans,
  pendingCoinflipChallenges,
  pendingScreenings,
  playerStats,
  pots,
  reminders,
  rolePanelRoles,
  rolePanels,
  rolls,
  shopCosmetics,
  socialActions,
  spins,
  ticketCategories,
  ticketPanels,
  ticketQuestions,
  ticketStaffRoles,
  tickets,
  wallets,
} from '../../db/schema.js';

/**
 * Every table with a `guild_id` column. A new one must be added here, or a removed server's rows
 * in it are never deleted (test/guild-cleanup.test.ts checks every table in the database).
 */
export const guildTables = [
  wallets,
  ledger,
  spins,
  flips,
  rolls,
  playerStats,
  shopCosmetics,
  pots,
  guildSettings,
  guildAutoRoles,
  guildAlwaysRoles,
  guildGameChannels,
  guildAiChatChannels,
  aiChatTurns,
  guildHallAllowedChannels,
  hallOfFameEntries,
  pendingCoinflipChallenges,
  giveaways,
  giveawayRoles,
  giveawayEntries,
  giveawayWinners,
  giveawayBlocks,
  moderationCases,
  moderationCaseEdits,
  moderationChannelLocks,
  moderationTempBans,
  moderationEscalationRules,
  moderationAppeals,
  antinukeTrusted,
  antinukeQuarantines,
  antinukeQuarantineRoles,
  pendingScreenings,
  reminders,
  socialActions,
  rolePanels,
  rolePanelRoles,
  ticketPanels,
  ticketCategories,
  ticketStaffRoles,
  ticketQuestions,
  tickets,
  departedGuilds,
] as const;

/** Deletes everything stored for a server, in one transaction. */
export function purgeGuild(db: DbOrTx, guildId: string): void {
  db.transaction((tx) => {
    for (const table of guildTables) tx.delete(table).where(eq(table.guildId, guildId)).run();
    tx.delete(jobRuns)
      .where(eq(jobRuns.name, `member-reconcile:${guildId}`))
      .run();
  });
}
