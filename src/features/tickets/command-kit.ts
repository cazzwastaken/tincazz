import {
  type ChatInputCommandInteraction,
  type Guild,
  PermissionFlagsBits,
  type Role,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { logConfig } from '../logs/send.js';
import type { Requirement } from '../roles/commands.js';
import type { EnsureResult } from '../ui/card-sync.js';
import { accents, card, cardReply, graphemes } from '../ui/index.js';
import type { TicketConfigChange } from './log-text.js';

/**
 * Shared by the `/tickets` subcommands. Kept out of `commands/` so Sapphire does not load them.
 * Each subcommand checks Manage Server on a freshly fetched member (`fetchCaller`, which defers
 * privately) before it changes anything.
 */

export interface TicketCommandDeps {
  db: Db;
}

export const ticketsNeedManageServer = 'You need the Manage Server permission to use `/tickets`.';

/** What every `/tickets` subcommand needs of the caller, server-wide. */
export const manageTickets: Requirement = [
  PermissionFlagsBits.ManageGuild,
  ticketsNeedManageServer,
];

export const done = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.brand, text)));

export const refuse = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.error, text)));

export const noPanel = "That ticket panel doesn't exist: pick one from the list.";
export const noCategory = "That ticket type doesn't exist: pick one from the list.";

export function logTicketChange(guildId: string, actorId: string, change: TicketConfigChange) {
  void logConfig(guildId, { type: 'tickets_changed', actorId, change });
}

/** How a panel's card took a change, said after the change itself. */
export function panelSyncText(result: EnsureResult, channelId: string): string {
  switch (result) {
    case 'edited':
      return '';
    case 'reposted':
      return ` I posted the panel again in <#${channelId}>.`;
    default:
      return ` ⚠️ I couldn't update the panel in <#${channelId}>: check my permissions there.`;
  }
}

const customEmoji = /^<a?:\w{2,32}:(\d{17,20})>$/;
const emojiLike = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

export const ticketEmojiProblem =
  'Give one emoji, such as 🎫, or a custom emoji from a server I am in.';

/**
 * A ticket type's emoji from what staff typed: one emoji, or a custom emoji `known` says the bot
 * can use (Discord refuses a whole panel over an emoji it can't). Undefined for anything else.
 */
export function parseTicketEmoji(raw: string, known: (id: string) => boolean): string | undefined {
  const text = raw.trim();
  const custom = customEmoji.exec(text);
  if (custom) return custom[1] && known(custom[1]) ? text : undefined;
  return graphemes(text).length === 1 && emojiLike.test(text) ? text : undefined;
}

/** Why a role can't staff tickets, or undefined. */
export function ticketStaffRoleProblem(
  guild: Guild,
  role: Pick<Role, 'id' | 'managed'> | undefined,
) {
  if (!role) return "That role isn't in this server anymore.";
  if (role.id === guild.id)
    return '`@everyone` can’t be a staff role: everyone could handle every ticket.';
  if (role.managed)
    return 'That role belongs to a bot or an integration: pick a role your staff have.';
  return undefined;
}
