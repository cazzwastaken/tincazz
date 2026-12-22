import { container } from '@sapphire/framework';
import type { ButtonInteraction, ContainerBuilder } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { logEconomy, logMod } from '../logs/index.js';
import { accents, card, cardReply } from '../ui/index.js';
import {
  alreadyEnteredCard,
  claimCard,
  detailsCard,
  enteredCard,
  entrantsCard,
  entryClosedCard,
  entryDeniedCard,
  type GiveawayView,
  leftCard,
  notLeftCard,
  removedFromGiveaway,
} from './cards.js';
import { giveaway } from './config.js';
import { decodeGiveawayId, type GiveawayButton } from './custom-ids.js';
import { drawTotals, memberLoyalty, withLoyalty } from './loyalty.js';
import {
  type EntrantFacts,
  entryChecklist,
  evaluateEntry,
  factsFromApiMember,
  factsFromGuildMember,
  rejoinedSince,
} from './requirements.js';
import { giveawayBlocklist } from './settings.js';
import {
  claimPrize,
  countEntrants,
  dropEntry,
  enterGiveaway,
  entrantsPage,
  entryOf,
  entryPosition,
  type Giveaway,
  getGiveaway,
  giveawayRules,
  giveawayWinnerIds,
  giveawayWinners,
  isRemovedEntrant,
  leaveGiveaway,
  requestGiveawayCardRefresh,
} from './store.js';

/**
 * What the giveaway buttons do, kept out of `interaction-handlers/` so the handler stays thin.
 * Every answer is private and comes straight from the database (no Discord request first), so it
 * lands within Discord's 3 seconds. A custom ID only says which giveaway: each press reads it
 * again and checks the server.
 */

/** Everything a giveaway card shows, read from the database. */
export function giveawayView(db: DbOrTx, row: Giveaway): GiveawayView {
  return {
    row,
    rules: giveawayRules(db, row.guildId, row.id),
    entryCount: countEntrants(db, row),
    winners: giveawayWinners(db, row.guildId, row.id),
  };
}

/** The button's ID, when it decodes as `kind` and names the interaction's server. */
function pressed(
  interaction: ButtonInteraction,
  kind: GiveawayButton,
): { guildId: string; giveawayId: number; page?: number } | null {
  const id = decodeGiveawayId(interaction.customId);
  return id?.kind === kind && id.guildId === interaction.guildId ? id : null;
}

const reply = (interaction: ButtonInteraction, shown: ContainerBuilder) =>
  interaction.reply(cardReply(shown, { ephemeral: true }));

/** The presser as the entry rules read them, from the member the interaction carries. */
function memberFacts(interaction: ButtonInteraction): EntrantFacts | null {
  if (interaction.inCachedGuild()) return factsFromGuildMember(interaction.member);
  if (interaction.inRawGuild()) return factsFromApiMember(interaction.member);
  return null;
}

/**
 * The presser's entry in an open giveaway. One from before they left and rejoined the server while
 * the bot was away is deleted here, as the leave event would have done, so they can enter again.
 */
function currentEntry(db: DbOrTx, row: Giveaway, facts: EntrantFacts, now: number) {
  const entry = entryOf(db, row, facts.userId);
  if (entry === undefined || !rejoinedSince(row, entry, facts.joinedAt)) return entry;
  dropEntry(db, row, facts.userId);
  requestGiveawayCardRefresh(db, row, now);
  return undefined;
}

const unreadable = "I couldn't read your roles. Try again in a moment.";

const isOpen = (row: Giveaway | undefined, now: number): row is Giveaway =>
  row?.status === 'open' && (row.endsAt === null || row.endsAt > now);

/**
 * Enter (Grab it on a drop): checks every rule against the presser, then stores the entry. A
 * refusal lists each rule with ✅ or ❌; an entry answers with the entries and a Leave button, and
 * brings the card's count update forward. The entry that fills a drop ends it in the same
 * transaction, which also wakes the runner to announce it.
 */
export async function enterGiveawayButton(interaction: ButtonInteraction): Promise<unknown> {
  const id = pressed(interaction, 'enter');
  if (id === null) return;
  const { db } = container;
  const now = Date.now();
  const row = getGiveaway(db, id.guildId, id.giveawayId);
  if (!isOpen(row, now)) return reply(interaction, entryClosedCard(row, now));

  const facts = memberFacts(interaction);
  if (facts === null) return reply(interaction, card(accents.error, unreadable));
  const entered = currentEntry(db, row, facts, now);
  if (entered !== undefined) {
    const loyalty = memberLoyalty(db, row, interaction.user.id, entered.joinedAt, now);
    return reply(interaction, alreadyEnteredCard(row, entered.entries, loyalty));
  }
  if (isRemovedEntrant(db, row, interaction.user.id)) {
    return reply(interaction, card(accents.error, removedFromGiveaway));
  }

  const rules = giveawayRules(db, row.guildId, row.id);
  const blocks = giveawayBlocklist(db, row.guildId);
  const verdict = evaluateEntry(row, rules, blocks, facts, now);
  if (!verdict.ok) {
    const checklist = entryChecklist(row, rules, blocks, facts, now);
    // Roles and boosting can be fixed and pressed again for; ages and exclusions cannot.
    const fixable = verdict.unmet.some(
      (reason) => reason.kind === 'missing-role' || reason.kind === 'boosters',
    );
    return reply(interaction, entryDeniedCard(checklist, fixable));
  }

  const outcome = enterGiveaway(db, row, facts.userId, verdict.weight, now, facts.joinedAt);
  const loyalty = memberLoyalty(db, row, facts.userId, facts.joinedAt, now);
  switch (outcome.kind) {
    case 'entered':
      if (!outcome.ended) {
        requestGiveawayCardRefresh(db, row, now);
        return reply(interaction, enteredCard(row, outcome.entries, false, loyalty));
      }
      // The drop filled and ended in the entry's transaction, which made it due for the runner
      // (card and announcement); no draw follows, so its logs are sent here, even if the answer
      // fails.
      try {
        return await reply(interaction, enteredCard(row, outcome.entries, true));
      } finally {
        logFilledDrop(db, row, now);
      }
    case 'removed':
      return reply(interaction, card(accents.error, removedFromGiveaway));
    case 'already':
      return reply(interaction, alreadyEnteredCard(row, outcome.entries, loyalty));
    case 'full':
      return reply(interaction, entryClosedCard(row, now, true));
    case 'closed':
      return reply(interaction, entryClosedCard(getGiveaway(db, row.guildId, row.id), now));
  }
}

/** The end of a drop its last entry filled, and its coin payout, in the logs (fire and forget). */
function logFilledDrop(db: DbOrTx, row: Giveaway, now: number): void {
  const ended = getGiveaway(db, row.guildId, row.id) ?? row;
  const winners = giveawayWinnerIds(giveawayWinners(db, row.guildId, row.id));
  void logMod(
    row.guildId,
    {
      type: 'giveaway_ended',
      actorId: null,
      giveawayId: row.id,
      prize: row.prize,
      channelId: row.channelId,
      winnerCount: row.winnerCount,
      winners,
      entryCount: ended.entryCount ?? winners.length,
      coinPrize: row.coinPrize,
    },
    now,
  );
  if (row.coinPrize !== null && winners.length > 0) {
    void logEconomy(
      row.guildId,
      {
        type: 'giveaway_payout',
        giveawayId: row.id,
        prize: row.prize,
        coinsEach: row.coinPrize,
        winners,
        total: row.coinPrize * winners.length,
      },
      now,
    );
  }
}

/** Leave, on the private "You're in": takes the entry out, before the end, and says so there. */
export async function leaveGiveawayButton(interaction: ButtonInteraction): Promise<unknown> {
  const id = pressed(interaction, 'leave');
  if (id === null) return;
  const { db } = container;
  const now = Date.now();
  const row = getGiveaway(db, id.guildId, id.giveawayId);
  if (isOpen(row, now) && leaveGiveaway(db, row, interaction.user.id)) {
    requestGiveawayCardRefresh(db, row, now);
    return interaction.update(cardReply(leftCard(row)));
  }
  return interaction.update(cardReply(notLeftCard(row, now)));
}

/**
 * Entrants: a private page of who entered, with the presser's place. The card's button answers
 * with the first page; Prev and Next (which carry a page) change that private message.
 */
export async function entrantsButton(interaction: ButtonInteraction): Promise<unknown> {
  const id = pressed(interaction, 'entrants');
  if (id === null) return;
  const { db } = container;
  const now = Date.now();
  const row = getGiveaway(db, id.guildId, id.giveawayId);
  if (row === undefined || row.status === 'deleted') {
    return reply(interaction, entryClosedCard(undefined, now));
  }
  const size = giveaway.entrantsPageSize;
  const total = countEntrants(db, row);
  // Entrants can leave between two presses: a page past the end shows the last one.
  const page = Math.min(id.page ?? 0, Math.max(0, Math.ceil(total / size) - 1));
  const list = entrantsPage(db, row, page, size);
  const viewerId = interaction.user.id;
  const shown = entrantsCard(
    giveawayView(db, row),
    page,
    { total: list.total, rows: withLoyalty(db, row, list.rows, now) },
    viewerId,
    entryPosition(db, row, viewerId),
  );
  return id.page === undefined ? reply(interaction, shown) : interaction.update(cardReply(shown));
}

/**
 * Details: the rules, the presser's own checklist, entries and odds, and the entrant count. The
 * odds read the entries' sum from the database; only a loyalty giveaway weighs every
 * entrant (`drawTotals` keeps a large one's bonuses for a minute).
 */
export async function detailsButton(interaction: ButtonInteraction): Promise<unknown> {
  const id = pressed(interaction, 'details');
  if (id === null) return;
  const { db } = container;
  const now = Date.now();
  const row = getGiveaway(db, id.guildId, id.giveawayId);
  if (!isOpen(row, now)) return reply(interaction, entryClosedCard(row, now));

  const facts = memberFacts(interaction);
  if (facts === null) return reply(interaction, card(accents.error, unreadable));
  const entry = currentEntry(db, row, facts, now);
  const view = giveawayView(db, row);
  const blocks = giveawayBlocklist(db, row.guildId);
  const verdict = evaluateEntry(row, view.rules, blocks, facts, now);
  const joinedAt = entry === undefined ? facts.joinedAt : entry.joinedAt;
  return reply(
    interaction,
    detailsCard(view, {
      checklist: entryChecklist(row, view.rules, blocks, facts, now),
      eligible: verdict.ok ? verdict : { ok: false },
      entry,
      loyalty: memberLoyalty(db, row, interaction.user.id, joinedAt, now),
      removed: isRemovedEntrant(db, row, interaction.user.id),
      totals: drawTotals(db, row, now),
    }),
  );
}

/** Claim, on the winners announcement: only a winner, before their deadline. */
export async function claimButton(interaction: ButtonInteraction): Promise<unknown> {
  const id = pressed(interaction, 'claim');
  if (id === null) return;
  const { db } = container;
  const now = Date.now();
  const row = getGiveaway(db, id.guildId, id.giveawayId);
  if (row === undefined) return reply(interaction, entryClosedCard(undefined, now));
  const outcome = claimPrize(db, row, interaction.user.id, now);
  return reply(interaction, claimCard(outcome, row.hostId));
}
