import { and, desc, eq, lt, ne, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  aiChatTurns,
  flips,
  giveawayBlocks,
  giveawayEntries,
  giveaways,
  giveawayWinners,
  hallOfFameEntries,
  ledger,
  moderationAppeals,
  moderationCases,
  moderationTempBans,
  pendingCoinflipChallenges,
  pendingScreenings,
  playerStats,
  pots,
  reminders,
  rolls,
  shopCosmetics,
  shopRolePurchases,
  socialActions,
  spins,
  tickets,
  wallets,
} from '../../db/schema.js';
import { ownWords } from '../ai-chat/index.js';
import { ticketAnswers } from '../tickets/index.js';
import { privacyExport } from './config.js';

const { pageRows } = privacyExport;

/** Whose rows are read. `guildId` is empty for the sections that belong to no server. */
export interface Scope {
  db: DbOrTx;
  userId: string;
  guildId: string;
}

/** One entry of the file. Never holds another person's ID, name or text. */
type Entry = Record<string, unknown>;

/**
 * One kind of data in the file. Every field is picked by hand in the section's own function, so a
 * new column never slips into the file unread.
 */
export interface Section {
  /** The key in the file. */
  name: string;
  /** What it means, for the file's `readme`. */
  about: string;
  /** The schema's user ID columns (`table.column`) this section looks the user up by. */
  columns: readonly string[];
  /** Other user ID columns whose meaning for the user the entries give. */
  shows?: readonly string[];
  /** Entries newest first, one query per page. */
  pages(scope: Scope): Iterable<Entry[]>;
  /** At most one entry: written as an object, not a list. */
  single?: true;
}

const time = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** Pages of a query that takes the last row it returned, so no page reads what came before it. */
function paged<Row>(
  query: (scope: Scope, after: Row | undefined) => Row[],
  show: (row: Row, userId: string) => Entry,
): Section['pages'] {
  return function* (scope) {
    let after: Row | undefined;
    for (;;) {
      const rows = query(scope, after);
      if (rows.length > 0) yield rows.map((row) => show(row, scope.userId));
      if (rows.length < pageRows) return;
      after = rows.at(-1);
    }
  };
}

/** One query, for data with few rows per user. */
function all<Row>(
  query: (scope: Scope) => Row[],
  show: (row: Row, userId: string) => Entry,
): Section['pages'] {
  return function* (scope) {
    const rows = query(scope);
    if (rows.length > 0) yield rows.map((row) => show(row, scope.userId));
  };
}

type Flip = typeof flips.$inferSelect;

/** The user's flips from one side: each side has its own index, which an `or` would not use well. */
const flipPages = (mine: typeof flips.challengerId | typeof flips.opponentId) =>
  paged<Flip>(
    ({ db, guildId, userId }, after) =>
      db
        .select()
        .from(flips)
        .where(
          and(
            eq(flips.guildId, guildId),
            eq(mine, userId),
            after ? lt(flips.id, after.id) : undefined,
          ),
        )
        .orderBy(desc(flips.id))
        .limit(pageRows)
        .all(),
    (row, userId) => ({
      at: time(row.createdAt),
      mode: row.mode,
      against: row.mode === 'bot' ? 'the bot' : 'other member',
      bet: row.bet,
      starterCalled: row.challengerSide,
      landedOn: row.resultSide,
      won: row.winnerId === userId,
      rake: row.rake,
    }),
  );

/** Acts of one direction added up per action, so no row stands for one other person. */
const socialPages = (mine: 'given' | 'received') =>
  all(
    ({ db, guildId, userId }) =>
      db
        .select({
          action: socialActions.action,
          times: sql<number>`sum(${socialActions.count})`,
          people: sql<number>`count(*)`,
          lastAt: sql<number>`max(${socialActions.updatedAt})`,
        })
        .from(socialActions)
        .where(
          mine === 'given'
            ? and(eq(socialActions.guildId, guildId), eq(socialActions.fromUserId, userId))
            : and(
                eq(socialActions.guildId, guildId),
                eq(socialActions.toUserId, userId),
                // To themselves: already counted as given.
                ne(socialActions.fromUserId, userId),
              ),
        )
        .groupBy(socialActions.action)
        .all(),
    (row) => ({ action: row.action, times: row.times, people: row.people, last: time(row.lastAt) }),
  );

/** What belongs to the user and not to a server. */
export const personalSections: readonly Section[] = [
  {
    name: 'reminders',
    about:
      'Your reminders, with the text you wrote. Delivered and failed ones are kept 7 days. A server or channel ID says where one is delivered.',
    columns: ['reminders.user_id'],
    pages: paged<typeof reminders.$inferSelect>(
      ({ db, userId }, after) =>
        db
          .select()
          .from(reminders)
          .where(and(eq(reminders.userId, userId), after ? lt(reminders.id, after.id) : undefined))
          .orderBy(desc(reminders.id))
          .limit(pageRows)
          .all(),
      (row) => ({
        number: row.id,
        text: row.text,
        messageLink: row.sourceUrl,
        deliveredBy: row.target,
        serverId: row.guildId,
        channelId: row.channelId,
        due: time(row.dueAt),
        repeatEveryMs: row.intervalMs,
        status: row.status,
        created: time(row.createdAt),
        lastSent: time(row.firedAt),
      }),
    ),
  },
  {
    name: 'openCoinflips',
    about:
      'Coinflip challenges you made or were sent that are open, or closed with their message not updated yet.',
    columns: [
      'pending_coinflip_challenges.challenger_id',
      'pending_coinflip_challenges.opponent_id',
    ],
    // No index on the players: the table only holds the live challenges.
    pages: all(
      ({ db, userId }) =>
        db
          .select()
          .from(pendingCoinflipChallenges)
          .where(
            or(
              eq(pendingCoinflipChallenges.challengerId, userId),
              eq(pendingCoinflipChallenges.opponentId, userId),
            ),
          )
          .all(),
      (row, userId) => ({
        serverId: row.guildId,
        you: row.challengerId === userId ? 'made it' : 'were challenged',
        bet: row.bet,
        starterCalled: row.side,
        expires: time(row.expiresAt),
      }),
    ),
  },
];

/** What is kept per server, except the long histories. */
export const serverSections: readonly Section[] = [
  {
    name: 'wallet',
    about:
      'Your coins, your /daily streak, whether you hold a streak freeze and when you last claimed each reward. `left` is when the bot saw you leave.',
    columns: ['wallets.user_id'],
    single: true,
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select()
          .from(wallets)
          .where(and(eq(wallets.guildId, guildId), eq(wallets.userId, userId)))
          .all(),
      (row) => ({
        balance: row.balance,
        dailyStreak: row.dailyStreak,
        streakFreeze: row.streakFreeze,
        lastDaily: time(row.lastDailyAt),
        lastBailout: time(row.lastBailoutAt),
        lastChatReward: time(row.lastChatRewardAt),
        lastCollect: time(row.lastCollectAt),
        left: time(row.departedAt),
        created: time(row.createdAt),
      }),
    ),
  },
  {
    name: 'shopCosmetics',
    about: 'Accents, titles and badges you bought in /shop, and which ones you wear.',
    columns: ['shop_cosmetics.user_id'],
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select()
          .from(shopCosmetics)
          .where(and(eq(shopCosmetics.guildId, guildId), eq(shopCosmetics.userId, userId)))
          .orderBy(desc(shopCosmetics.boughtAt), desc(shopCosmetics.itemId))
          .all(),
      (row) => ({
        item: row.itemId,
        kind: row.kind,
        wearing: row.equipped,
        price: row.pricePaid,
        bought: time(row.boughtAt),
      }),
    ),
  },
  {
    name: 'shopRoles',
    about:
      'Roles you bought in /shop. `price` is the first payment; renewals are in `coinChanges`. `ends` is empty for a role bought for good. `pending` is still being given, `refunded` was paid back, `ended` is over.',
    columns: ['shop_role_purchases.user_id'],
    pages: paged<typeof shopRolePurchases.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(shopRolePurchases)
          .where(
            and(
              eq(shopRolePurchases.guildId, guildId),
              eq(shopRolePurchases.userId, userId),
              after ? lt(shopRolePurchases.id, after.id) : undefined,
            ),
          )
          .orderBy(desc(shopRolePurchases.id))
          .limit(pageRows)
          .all(),
      (row) => ({
        number: row.id,
        roleId: row.roleId,
        status: row.status,
        price: row.price,
        durationMs: row.durationMs,
        bought: time(row.createdAt),
        ends: time(row.expiresAt),
      }),
    ),
  },
  {
    name: 'gameTotals',
    about: 'Your game totals, which /stats and the leaderboards show.',
    columns: ['player_stats.user_id'],
    single: true,
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select()
          .from(playerStats)
          .where(and(eq(playerStats.guildId, guildId), eq(playerStats.userId, userId)))
          .all(),
      (row) => ({
        spins: row.spins,
        wins: row.wins,
        jackpots: row.jackpots,
        wagered: row.wagered,
        won: row.won,
        biggestWin: row.biggestWin,
        bestOdds: row.bestOdds,
        coinflips: row.flips,
        coinflipWins: row.flipWins,
        coinflipWagered: row.flipWagered,
        coinflipWon: row.flipWon,
        coinflipWageredAgainstBot: row.botFlipWagered,
        coinflipWonAgainstBot: row.botFlipWon,
        diceRolls: row.rolls,
        diceWins: row.rollWins,
        diceWagered: row.rollWagered,
        diceWon: row.rollWon,
      }),
    ),
  },
  {
    name: 'lastPotWin',
    about: 'Present when you are the last person who won the pot.',
    columns: ['pots.last_winner_id'],
    single: true,
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select({ at: pots.lastWonAt })
          .from(pots)
          .where(and(eq(pots.guildId, guildId), eq(pots.lastWinnerId, userId)))
          .all(),
      (row) => ({ at: time(row.at) }),
    ),
  },
  {
    name: 'actionsGiven',
    about:
      'How often you used each /act action, and on how many people (yourself included). Who they are is left out.',
    columns: ['social_actions.from_user_id'],
    pages: socialPages('given'),
  },
  {
    name: 'actionsReceived',
    about: 'How often others used each /act action on you. Who they are is left out.',
    columns: ['social_actions.to_user_id'],
    pages: socialPages('received'),
  },
  {
    name: 'giveawaysHosted',
    about: 'Giveaways you host, with their prize and description.',
    columns: ['giveaways.host_id'],
    pages: paged<typeof giveaways.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(giveaways)
          .where(
            and(
              eq(giveaways.guildId, guildId),
              eq(giveaways.hostId, userId),
              after ? lt(giveaways.id, after.id) : undefined,
            ),
          )
          .orderBy(desc(giveaways.id))
          .limit(pageRows)
          .all(),
      (row) => ({
        number: row.id,
        kind: row.kind,
        status: row.status,
        prize: row.prize,
        description: row.description,
        winners: row.winnerCount,
        coinPrize: row.coinPrize,
        starts: time(row.startsAt),
        ends: time(row.endsAt),
      }),
    ),
  },
  {
    name: 'giveawaysSponsored',
    about: 'Giveaways that name you as the sponsor. The host wrote their text, so it is left out.',
    columns: ['giveaways.sponsor_id'],
    pages: paged<{ id: number; status: string; endsAt: number | null }>(
      ({ db, guildId, userId }, after) =>
        db
          .select({ id: giveaways.id, status: giveaways.status, endsAt: giveaways.endsAt })
          .from(giveaways)
          .where(
            and(
              eq(giveaways.guildId, guildId),
              eq(giveaways.sponsorId, userId),
              after ? lt(giveaways.id, after.id) : undefined,
            ),
          )
          .orderBy(desc(giveaways.id))
          .limit(pageRows)
          .all(),
      (row) => ({ number: row.id, status: row.status, ends: time(row.endsAt) }),
    ),
  },
  {
    name: 'giveawayEntries',
    about:
      'Giveaways you entered. `joinedServer` is when you had joined the server, `removed` when staff took you out. Kept 30 days after the end.',
    columns: ['giveaway_entries.user_id'],
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select()
          .from(giveawayEntries)
          .where(and(eq(giveawayEntries.guildId, guildId), eq(giveawayEntries.userId, userId)))
          // The `+` keeps SQLite on the user's index: for this order it would read everyone's.
          .orderBy(sql`+${giveawayEntries.giveawayId} desc`)
          .all(),
      (row) => ({
        giveaway: row.giveawayId,
        entries: row.entries,
        entered: time(row.enteredAt),
        joinedServer: time(row.joinedAt),
        removed: time(row.removedAt),
      }),
    ),
  },
  {
    name: 'giveawayWins',
    about: 'Giveaways that drew you as a winner. `replaced` means the prize went to someone else.',
    columns: ['giveaway_winners.user_id'],
    // The table's key gives a giveaway one row per member, so its number is enough to page by.
    pages: paged<typeof giveawayWinners.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(giveawayWinners)
          .where(
            and(
              eq(giveawayWinners.guildId, guildId),
              eq(giveawayWinners.userId, userId),
              after ? lt(giveawayWinners.giveawayId, after.giveawayId) : undefined,
            ),
          )
          .orderBy(desc(giveawayWinners.giveawayId))
          .limit(pageRows)
          .all(),
      (row) => ({
        giveaway: row.giveawayId,
        round: row.round,
        state: row.state,
        drawn: time(row.drawnAt),
        claimBy: time(row.claimDeadline),
        claimed: time(row.claimedAt),
        replaced: time(row.replacedAt),
        messaged: time(row.dmAt),
      }),
    ),
  },
  {
    name: 'giveawayBlock',
    about: 'Present when the server keeps you out of its giveaways.',
    columns: ['giveaway_blocks.target_id'],
    single: true,
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select({ kind: giveawayBlocks.kind })
          .from(giveawayBlocks)
          .where(
            and(
              eq(giveawayBlocks.guildId, guildId),
              eq(giveawayBlocks.kind, 'user'),
              eq(giveawayBlocks.targetId, userId),
            ),
          )
          .all(),
      () => ({ blocked: true }),
    ),
  },
  {
    name: 'moderationCases',
    about:
      "Moderation cases about you: number, action, status and dates. The reason and the moderator are left out: ask the server's staff. `imported` ones come from another bot's history.",
    columns: ['moderation_cases.target_id'],
    pages: paged<typeof moderationCases.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(moderationCases)
          .where(
            and(
              eq(moderationCases.guildId, guildId),
              eq(moderationCases.targetId, userId),
              // Staff's internal notes: the readme says the category is withheld, for everyone.
              ne(moderationCases.action, 'note'),
              after ? lt(moderationCases.id, after.id) : undefined,
            ),
          )
          .orderBy(desc(moderationCases.id))
          .limit(pageRows)
          .all(),
      (row) => ({
        number: row.id,
        action: row.action,
        status: row.status,
        at: time(row.createdAt),
        expires: time(row.expiresAt),
        durationMs: row.expiresAt === null ? null : row.expiresAt - row.createdAt,
        relatedCase: row.relatedCaseId,
        imported: row.importChannelId !== null,
      }),
    ),
  },
  {
    name: 'timedBan',
    about: 'Present while you have a ban that ends by itself: when, and the case that set it.',
    columns: ['moderation_temp_bans.user_id'],
    single: true,
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select()
          .from(moderationTempBans)
          .where(
            and(eq(moderationTempBans.guildId, guildId), eq(moderationTempBans.userId, userId)),
          )
          .all(),
      (row) => ({ case: row.caseId, ends: time(row.expiresAt) }),
    ),
  },
  {
    name: 'banAppeals',
    about:
      'Your ban appeals, with the text you wrote and what became of them. Who decided, and any reason they gave, is left out.',
    columns: ['moderation_appeals.user_id'],
    pages: paged<typeof moderationAppeals.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(moderationAppeals)
          .where(
            and(
              eq(moderationAppeals.guildId, guildId),
              eq(moderationAppeals.userId, userId),
              after ? lt(moderationAppeals.caseId, after.caseId) : undefined,
            ),
          )
          .orderBy(desc(moderationAppeals.caseId))
          .limit(pageRows)
          .all(),
      (row) => ({
        case: row.caseId,
        text: row.text,
        status: row.status,
        sent: time(row.createdAt),
        decided: time(row.decidedAt),
      }),
    ),
  },
  {
    name: 'tickets',
    about:
      "Tickets you opened, with the server's form questions and your answers (kept 30 days after closing). A close reason is included only when you closed it yourself. The bot does not store the messages in a ticket.",
    columns: ['tickets.opener_id'],
    pages: paged<typeof tickets.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(tickets)
          .where(
            and(
              eq(tickets.guildId, guildId),
              eq(tickets.openerId, userId),
              after ? lt(tickets.id, after.id) : undefined,
            ),
          )
          .orderBy(desc(tickets.id))
          .limit(pageRows)
          .all(),
      (row, userId) => ({
        number: row.id,
        status: row.status,
        opened: time(row.createdAt),
        lastActivity: time(row.lastActivityAt),
        answers: ticketAnswers(row),
        claimedBy: row.claimedBy === null ? null : roleOf(row.claimedBy, userId),
        closed: time(row.closedAt),
        closedBy: closerOf(row, userId),
        closeReason: row.closedBy === userId ? row.closeReason : null,
      }),
    ),
  },
  {
    name: 'hallOfFame',
    about:
      'Your messages in the Hall of Fame: their IDs and the highest count of people who reacted. The bot does not store their text.',
    columns: ['hall_of_fame_entries.author_id'],
    pages: paged<typeof hallOfFameEntries.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(hallOfFameEntries)
          .where(
            and(
              eq(hallOfFameEntries.guildId, guildId),
              eq(hallOfFameEntries.authorId, userId),
              after ? lt(hallOfFameEntries.messageId, after.messageId) : undefined,
            ),
          )
          .orderBy(desc(hallOfFameEntries.messageId))
          .limit(pageRows)
          .all(),
      (row) => ({
        messageId: row.messageId,
        channelId: row.channelId,
        hallMessageId: row.hallMessageId,
        status: row.status,
        reactions: row.peakCount,
        added: time(row.createdAt),
      }),
    ),
  },
  {
    name: 'aiChat',
    about:
      'Your questions to AI chat and its answers from the last 6 hours. What you quoted from a message you replied to is left out.',
    columns: ['ai_chat_turns.user_id'],
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select()
          .from(aiChatTurns)
          .where(and(eq(aiChatTurns.guildId, guildId), eq(aiChatTurns.userId, userId)))
          .orderBy(desc(aiChatTurns.createdAt))
          .all(),
      (row) => ({
        at: time(row.createdAt),
        channelId: row.channelId,
        question: ownWords(row.question),
        answer: row.answer,
      }),
    ),
  },
  {
    name: 'waitingForRoles',
    about: 'Present while you have joined but not finished the server screening.',
    columns: ['pending_screenings.user_id'],
    single: true,
    pages: all(
      ({ db, guildId, userId }) =>
        db
          .select()
          .from(pendingScreenings)
          .where(and(eq(pendingScreenings.guildId, guildId), eq(pendingScreenings.userId, userId)))
          .all(),
      (row) => ({ joined: time(row.joinedAt) }),
    ),
  },
];

/** The lists that grow with every play. Written last, sharing the room that is left. */
export const historySections: readonly Section[] = [
  {
    name: 'coinChanges',
    about:
      'Every change of your balance and why. `by` is there when staff made it; notes they wrote are left out. `ref` is the number of the spin, flip, roll or giveaway. Kept a year.',
    columns: ['ledger.user_id'],
    pages: paged<typeof ledger.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(ledger)
          .where(
            and(
              eq(ledger.guildId, guildId),
              eq(ledger.userId, userId),
              after ? lt(ledger.id, after.id) : undefined,
            ),
          )
          .orderBy(desc(ledger.id))
          .limit(pageRows)
          .all(),
      (row, userId) => ({
        at: time(row.createdAt),
        change: row.delta,
        balance: row.balanceAfter,
        reason: row.reason,
        ref: row.ref ?? undefined,
        by: row.actorId === null ? undefined : roleOf(row.actorId, userId),
      }),
    ),
  },
  {
    name: 'spins',
    about: 'Your slot spins. Kept 90 days.',
    columns: ['spins.user_id'],
    pages: paged<typeof spins.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(spins)
          .where(
            and(
              eq(spins.guildId, guildId),
              eq(spins.userId, userId),
              after ? lt(spins.id, after.id) : undefined,
            ),
          )
          .orderBy(desc(spins.id))
          .limit(pageRows)
          .all(),
      (row) => ({
        number: row.id,
        at: time(row.createdAt),
        mode: row.mode,
        reels: row.reels,
        result: row.result,
        bet: row.bet,
        payout: row.payout,
        potWon: row.potWon,
      }),
    ),
  },
  {
    name: 'diceRolls',
    about: 'Your dice rolls. Kept 90 days.',
    columns: ['rolls.user_id'],
    pages: paged<typeof rolls.$inferSelect>(
      ({ db, guildId, userId }, after) =>
        db
          .select()
          .from(rolls)
          .where(
            and(
              eq(rolls.guildId, guildId),
              eq(rolls.userId, userId),
              // In the order of `rolls_user_idx`, so a page is read from the index without a sort.
              after
                ? sql`(${rolls.createdAt}, ${rolls.id}) < (${after.createdAt}, ${after.id})`
                : undefined,
            ),
          )
          .orderBy(desc(rolls.createdAt), desc(rolls.id))
          .limit(pageRows)
          .all(),
      (row) => ({
        number: row.id,
        at: time(row.createdAt),
        bet: row.bet,
        call: row.call,
        target: row.target ?? undefined,
        dice: [row.die1, row.die2],
        won: row.won === 1,
        payout: row.payout,
        edge: row.edge,
      }),
    ),
  },
  {
    name: 'coinflipsStarted',
    about: 'Coinflips you started. Who you played is left out. Kept 90 days.',
    columns: ['flips.challenger_id'],
    shows: ['flips.winner_id'],
    pages: flipPages(flips.challengerId),
  },
  {
    name: 'coinflipsAccepted',
    about: 'Coinflips you took up from someone else, who is left out. Kept 90 days.',
    columns: ['flips.opponent_id'],
    pages: flipPages(flips.opponentId),
  },
];

/** `you`, or `staff` for anyone else: their ID is theirs. */
function roleOf(id: string, userId: string): 'you' | 'staff' {
  return id === userId ? 'you' : 'staff';
}

function closerOf(row: typeof tickets.$inferSelect, userId: string) {
  if (row.closedAt === null) return null;
  return row.closedBy === null ? 'the bot' : roleOf(row.closedBy, userId);
}

const staffWork =
  "what someone did as a server's staff, which is that server's record about another member";
const protection =
  "a server's protection against raids and takeovers, which would help someone get around it";

/**
 * The user ID columns the file leaves out, each with the reason. The file's `readme` names the
 * same categories (`withheldText`), for everyone alike, so it never says whether there is a row.
 */
export const notExported: Readonly<Record<string, string>> = {
  'ledger.actor_id': `${staffWork}; the member's own row says \`by: staff\``,
  'moderation_cases.actor_id': staffWork,
  'moderation_case_edits.actor_id': staffWork,
  'moderation_appeals.decided_by': staffWork,
  'tickets.claimed_by': `${staffWork}; the opener's row says \`claimedBy: staff\``,
  'tickets.closed_by': `${staffWork}; the opener's row says who by role`,
  'ticket_panels.created_by': "who set up a server's ticket panel: part of the server's settings",
  'antinuke_trusted.user_id': protection,
  'antinuke_quarantines.user_id': protection,
  'antinuke_quarantine_roles.user_id': protection,
};

/** The file's list of what it leaves out. */
export const withheldText: readonly string[] = [
  "Reasons and moderators of moderation cases, and any internal notes staff keep: ask that server's staff.",
  "Records of what you did as a server's staff (cases, tickets, appeals, coins given or taken, ticket panels): they are about other members or the server.",
  "How a server's protection against raids and takeovers is set up, and who it trusts or has restricted: ask that server's staff.",
  'Other people: their IDs, names and text. You see `other member`, `staff` or a count instead.',
];
