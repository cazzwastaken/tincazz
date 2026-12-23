import type { ApplicationCommandOptionChoiceData, AutocompleteInteraction } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { graphemes } from '../ui/index.js';
import { giveawayAccessProblem, giveawayStaffProblem } from './manage.js';
import { giveawaySettings } from './settings.js';
import { type Giveaway, type GiveawayStatus, searchGiveaways } from './store.js';

/** Statuses each subcommand's `id` choices offer: what it can act on. Every giveaway otherwise. */
const choiceStatuses: Readonly<Record<string, GiveawayStatus[]>> = {
  end: ['open'],
  cancel: ['scheduled', 'publishing', 'open'],
  edit: ['scheduled', 'open'],
  reroll: ['ended'],
  remove: ['open'],
};

const statusLabels: Record<GiveawayStatus, string> = {
  scheduled: 'scheduled',
  publishing: 'running',
  open: 'running',
  ended: 'ended',
  cancelled: 'cancelled',
  deleted: 'deleted',
};

/** Discord's longest choice name. */
const choiceNameLength = 100;
/** How many giveaways a search reads before the channel check, to still fill a list. */
const searchLimit = 100;
const maxChoices = 25;

/** `#3 · Nitro 1 month (running)`, the prize cut to fit Discord's 100 characters. */
export function giveawayChoiceName(row: Pick<Giveaway, 'id' | 'prize' | 'status'>): string {
  const head = `#${row.id} · `;
  const tail = ` (${statusLabels[row.status]})`;
  const room = choiceNameLength - head.length - tail.length;
  if (row.prize.length <= room) return `${head}${row.prize}${tail}`;
  let prize = '';
  for (const part of graphemes(row.prize)) {
    if (prize.length + part.length > room - 1) break;
    prize += part;
  }
  return `${head}${prize.trimEnd()}…${tail}`;
}

/**
 * The `id` choices for `/giveaway <subcommand>`: the server's giveaways matching what was typed,
 * newest first, only those the member may manage (none for a member who is not giveaway staff).
 */
export function giveawayChoices(
  interaction: AutocompleteInteraction<'cached'>,
  db: DbOrTx,
): ApplicationCommandOptionChoiceData<string>[] {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== 'id') return [];
  const { managerRoleId } = giveawaySettings(db, interaction.guildId);
  if (giveawayStaffProblem(managerRoleId, interaction.member, null)) return [];
  const statuses = choiceStatuses[interaction.options.getSubcommand()];
  return searchGiveaways(db, interaction.guildId, {
    ...(statuses ? { statuses } : {}),
    text: String(focused.value),
    limit: searchLimit,
  })
    .filter((row) => !giveawayAccessProblem(interaction, managerRoleId, row.channelId))
    .slice(0, maxChoices)
    .map((row) => ({ name: giveawayChoiceName(row), value: String(row.id) }));
}
