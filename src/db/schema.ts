import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const ledgerReasons = [
  'start',
  'daily',
  'cashback',
  'bailout',
  'collect',
  'chat',
  'free_prize', // legacy: free spins are gone, rows stay in history
  'bet',
  'payout',
  'pot_win',
  'flip_bet',
  'flip_win',
  'dice_bet',
  'dice_win',
  'admin_grant',
  'admin_take',
  'pruned',
  'giveaway', // a giveaway's coin prize, minted for each winner
  'shop_freeze', // `/shop`: spent coins are burned
  'shop_cosmetic',
  'shop_role', // a role bought or renewed; `ref` is the purchase
  'shop_role_refund', // the role was confirmed not given
] as const;
// 'free' is legacy (free spins are gone); old rows keep it.
export const spinModes = ['free', 'wager'] as const;
export const flipModes = ['bot', 'challenge', 'open'] as const;
export const autoRoleTargets = ['member', 'bot'] as const;
export const flipSides = ['heads', 'tails'] as const;
export const spinResults = ['none', 'pair', 'triple', 'jackpot'] as const;
export const diceCallKinds = ['high', 'low', 'seven', 'doubles', 'exact'] as const;
export const messageLogsModes = ['off', 'metadata', 'content'] as const;

export type LedgerReason = (typeof ledgerReasons)[number];
export type FlipMode = (typeof flipModes)[number];
export type FlipSide = (typeof flipSides)[number];
export type AutoRoleTarget = (typeof autoRoleTargets)[number];
export type SpinResult = (typeof spinResults)[number];

export const wallets = sqliteTable(
  'wallets',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    balance: integer('balance').notNull(),
    dailyStreak: integer('daily_streak').notNull().default(0),
    lastDailyAt: integer('last_daily_at'),
    /** Holds a streak freeze (`/shop`), used by the next daily after one missed UTC day. */
    streakFreeze: integer('streak_freeze', { mode: 'boolean' }).notNull().default(false),
    lastBailoutAt: integer('last_bailout_at'),
    lastChatRewardAt: integer('last_chat_reward_at'),
    lastCollectAt: integer('last_collect_at'),
    departedAt: integer('departed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.userId] }),
    check('wallets_balance_non_negative', sql`${table.balance} >= 0`),
    // The coins board: its count, a member's rank and a page are read from the index alone.
    index('wallets_guild_balance_idx').on(
      table.guildId,
      table.departedAt,
      table.balance,
      table.userId,
    ),
    index('wallets_guild_departed_idx').on(table.guildId, table.departedAt),
  ],
);

export const cosmeticKinds = ['accent', 'title', 'badge'] as const;
export type CosmeticKind = (typeof cosmeticKinds)[number];

/** Cosmetics members bought in `/shop`; `item_id` is a catalogue ID (`features/shop/catalogue.ts`). */
export const shopCosmetics = sqliteTable(
  'shop_cosmetics',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    itemId: text('item_id').notNull(),
    kind: text('kind', { enum: cosmeticKinds }).notNull(),
    equipped: integer('equipped', { mode: 'boolean' }).notNull().default(false),
    pricePaid: integer('price_paid').notNull(),
    boughtAt: integer('bought_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.userId, table.itemId] }),
    // One worn at a time of each kind.
    uniqueIndex('shop_cosmetics_equipped_idx')
      .on(table.guildId, table.userId, table.kind)
      .where(sql`${table.equipped} = 1`),
  ],
);

/** Roles staff sell in `/shop` (`/settings shop add`). */
export const shopRoleItems = sqliteTable(
  'shop_role_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    guildId: text('guild_id').notNull(),
    roleId: text('role_id').notNull(),
    price: integer('price').notNull(),
    /** How long a purchase lasts; null: for good. */
    durationMs: integer('duration_ms'),
    /** Goes up with every change, so a card showing the old item can't buy the new one. */
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('shop_role_items_guild_role_idx').on(table.guildId, table.roleId)],
);

export const shopPurchaseStatuses = ['pending', 'active', 'refunded', 'ended'] as const;

/** Role purchases; `features/shop/role-purchase.ts` has the states. Kept until the wallet goes. */
export const shopRolePurchases = sqliteTable(
  'shop_role_purchases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    roleId: text('role_id').notNull(),
    /** What was paid first, and what a refund gives back; renewals are only in the ledger. */
    price: integer('price').notNull(),
    durationMs: integer('duration_ms'),
    status: text('status', { enum: shopPurchaseStatuses }).notNull(),
    /** When the role is taken back; null: never. */
    expiresAt: integer('expires_at'),
    /** When the timer looks at it next: to settle a pending one or end a timed one. */
    nextTryAt: integer('next_try_at'),
    /** Set while Discord won't let the role be taken back. */
    blockedAt: integer('blocked_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    // One purchase of a role at a time: the last word against a double press.
    uniqueIndex('shop_role_purchases_live_idx')
      .on(table.guildId, table.userId, table.roleId)
      .where(sql`${table.status} in ('pending', 'active')`),
    index('shop_role_purchases_member_idx').on(table.guildId, table.userId, table.roleId),
    index('shop_role_purchases_next_idx').on(table.nextTryAt),
  ],
);

export const ledger = sqliteTable(
  'ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    delta: integer('delta').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    reason: text('reason', { enum: ledgerReasons }).notNull(),
    ref: integer('ref'),
    actorId: text('actor_id'),
    note: text('note'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // `/coins history`: the order rows were written in, which the running balances follow.
    index('ledger_user_idx').on(table.guildId, table.userId, table.id),
    // By time: cashback reads one day, retention the oldest rows.
    index('ledger_user_time_idx').on(table.guildId, table.userId, table.createdAt),
    // A member's rewarded chat messages by time: what a giveaway's loyalty bonus counts.
    index('ledger_chat_idx')
      .on(table.guildId, table.userId, table.createdAt)
      .where(sql`reason = 'chat'`),
  ],
);

export const spins = sqliteTable(
  'spins',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    mode: text('mode', { enum: spinModes }).notNull(),
    reels: text('reels').notNull(),
    result: text('result', { enum: spinResults }).notNull(),
    bet: integer('bet').notNull().default(0),
    payout: integer('payout').notNull().default(0),
    potWon: integer('pot_won').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('spins_user_idx').on(table.guildId, table.userId),
    // The bot status counts today's spins across every server.
    index('spins_created_idx').on(table.createdAt),
  ],
);

export const flips = sqliteTable(
  'flips',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    guildId: text('guild_id').notNull(),
    mode: text('mode', { enum: flipModes }).notNull(),
    challengerId: text('challenger_id').notNull(),
    opponentId: text('opponent_id'),
    bet: integer('bet').notNull(),
    challengerSide: text('challenger_side', { enum: flipSides }).notNull(),
    resultSide: text('result_side', { enum: flipSides }).notNull(),
    winnerId: text('winner_id'),
    rake: integer('rake').notNull(),
    messageId: text('message_id').unique(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('flips_guild_created_idx').on(table.guildId, table.createdAt),
    index('flips_challenger_idx').on(table.guildId, table.challengerId),
    index('flips_opponent_idx').on(table.guildId, table.opponentId),
  ],
);

export const rolls = sqliteTable(
  'rolls',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    bet: integer('bet').notNull(),
    call: text('call', { enum: diceCallKinds }).notNull(),
    /** The called total for an exact call, null otherwise. */
    target: integer('target'),
    die1: integer('die1').notNull(),
    die2: integer('die2').notNull(),
    /** 1 for a win, 0 for a loss. */
    won: integer('won').notNull(),
    payout: integer('payout').notNull(),
    edge: integer('edge').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('rolls_user_idx').on(table.guildId, table.userId, table.createdAt)],
);

export const playerStats = sqliteTable(
  'player_stats',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    spins: integer('spins').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    jackpots: integer('jackpots').notNull().default(0),
    wagered: integer('wagered').notNull().default(0),
    won: integer('won').notNull().default(0),
    biggestWin: integer('biggest_win').notNull().default(0),
    bestOdds: integer('best_odds').notNull().default(0),
    flips: integer('flips').notNull().default(0),
    flipWins: integer('flip_wins').notNull().default(0),
    flipWagered: integer('flip_wagered').notNull().default(0),
    flipWon: integer('flip_won').notNull().default(0),
    /** The part of `flipWagered` and `flipWon` from flips against the bot: what the board ranks. */
    botFlipWagered: integer('bot_flip_wagered').notNull().default(0),
    botFlipWon: integer('bot_flip_won').notNull().default(0),
    rolls: integer('rolls').notNull().default(0),
    rollWins: integer('roll_wins').notNull().default(0),
    rollWagered: integer('roll_wagered').notNull().default(0),
    rollWon: integer('roll_won').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.userId] }),
    index('player_stats_guild_biggest_win_idx').on(table.guildId, table.biggestWin),
    index('player_stats_guild_jackpots_idx').on(table.guildId, table.jackpots),
    index('player_stats_guild_spins_idx').on(table.guildId, table.spins),
  ],
);

export const pots = sqliteTable('pots', {
  guildId: text('guild_id').primaryKey(),
  amount: integer('amount').notNull(),
  lastWinnerId: text('last_winner_id'),
  lastWonAt: integer('last_won_at'),
});

/** What the join gate does with an account younger than its minimum age. */
export const gateAgeActions = ['kick', 'block'] as const;
export type GateAgeAction = (typeof gateAgeActions)[number];

/** How often the bot gives the honeypot channel a new name from its list. */
export const honeypotRotations = ['off', 'daily', 'weekly'] as const;
export type HoneypotRotation = (typeof honeypotRotations)[number];

/** What anti-nuke does when someone passes its threshold. */
export const antinukeModes = ['quarantine', 'alert'] as const;
export type AntinukeMode = (typeof antinukeModes)[number];

export const guildSettings = sqliteTable('guild_settings', {
  guildId: text('guild_id').primaryKey(),
  economyLogChannelId: text('economy_log_channel_id'),
  modLogChannelId: text('mod_log_channel_id'),
  configLogChannelId: text('config_log_channel_id'),
  messageLogsMode: text('message_logs_mode', { enum: messageLogsModes }).notNull().default('off'),
  /** Whether joins and leaves are posted to the mod log. */
  joinLogs: integer('join_logs', { mode: 'boolean' }).notNull().default(false),
  honeypotChannelId: text('honeypot_channel_id'),
  honeypotMessageId: text('honeypot_message_id'),
  honeypotKicks: integer('honeypot_kicks').notNull().default(0),
  /** When the honeypot last softbanned someone; null until it first does. */
  honeypotLastCaughtAt: integer('honeypot_last_caught_at'),
  /** Whether the hourly job renames the honeypot channel from the name list, and how often. */
  honeypotRotation: text('honeypot_rotation', { enum: honeypotRotations }).notNull().default('off'),
  /** When the bot last asked Discord to rename the honeypot channel (before the request). */
  honeypotRenamedAt: integer('honeypot_renamed_at'),
  /** Set when a rotation rename was refused and alerted, cleared by a rename that works. */
  honeypotRotationBlocked: integer('honeypot_rotation_blocked', { mode: 'boolean' })
    .notNull()
    .default(false),
  gambaJackpotRoleId: text('gamba_jackpot_role_id'),
  /** Where the Hall of Fame posts go; null means the Hall of Fame is off. */
  hallChannelId: text('hall_channel_id'),
  /** Distinct reactors a message needs to be inducted. */
  hallThreshold: integer('hall_threshold').notNull().default(5),
  gameChannelsRestricted: integer('game_channels_restricted', { mode: 'boolean' })
    .notNull()
    .default(false),
  /** Whether AI chat answers @-mentions here; off until an admin turns it on. */
  aiChatEnabled: integer('ai_chat_enabled', { mode: 'boolean' }).notNull().default(false),
  /** The server staff's own instructions for AI chat; null means the bot's defaults only. */
  aiChatPrompt: text('ai_chat_prompt'),
  /** Whether a question about the conversation may read the channel's recent messages. */
  aiChatChannelContext: integer('ai_chat_channel_context', { mode: 'boolean' })
    .notNull()
    .default(false),
  /** Whether AI chat may look up this server's members, roles, channels and coin stats. */
  aiChatServerInfo: integer('ai_chat_server_info', { mode: 'boolean' }).notNull().default(false),
  /** Members with this role get AI chat answers in every channel, not only the listed ones. */
  aiChatBypassRoleId: text('ai_chat_bypass_role_id'),
  /** Whether the moderation commands DM a warned, timed out, kicked or banned member unless told otherwise. */
  modDmNotify: integer('mod_dm_notify', { mode: 'boolean' }).notNull().default(true),
  /** Whether those DMs carry the case reason unless told otherwise. */
  modDmReason: integer('mod_dm_reason', { mode: 'boolean' }).notNull().default(true),
  /** Join gate: where its Verify panel is posted; null means the panel is off. */
  gateChannelId: text('gate_channel_id'),
  /** The role the Verify button gives. */
  gateRoleId: text('gate_role_id'),
  /** The panel message, re-posted when deleted. */
  gateMessageId: text('gate_message_id'),
  /** Accounts younger than this many days are kicked or refused; 0 is off. */
  gateMinAgeDays: integer('gate_min_age_days').notNull().default(0),
  gateAgeAction: text('gate_age_action', { enum: gateAgeActions }).notNull().default('kick'),
  /** Anti-nuke: off until an authorized staff member runs `/antinuke enable`. */
  antinukeEnabled: integer('antinuke_enabled', { mode: 'boolean' }).notNull().default(false),
  /** Destructive actions by one person within the window that trigger a response. */
  antinukeThreshold: integer('antinuke_threshold').notNull().default(5),
  antinukeWindowSeconds: integer('antinuke_window_seconds').notNull().default(60),
  antinukeMode: text('antinuke_mode', { enum: antinukeModes }).notNull().default('quarantine'),
  /** Where ban appeals are posted for staff; null means appeals are off. */
  appealsChannelId: text('appeals_channel_id'),
  /** A role pinged when a new appeal is posted; null means no ping. */
  appealsPingRoleId: text('appeals_ping_role_id'),
  /** Where closed tickets' transcripts are posted for staff; null means no transcripts. */
  ticketTranscriptChannelId: text('ticket_transcript_channel_id'),
  /** How many tickets one member may have open at once in this server. */
  ticketMaxOpen: integer('ticket_max_open').notNull().default(1),
  /** Open tickets with no message for this many hours are closed; null means never. */
  ticketAutoCloseHours: integer('ticket_auto_close_hours'),
  /** The server's own prefix for prefix commands; null means the bot's default (`COMMAND_PREFIX`). */
  commandPrefix: text('command_prefix'),
  /** Members with this role can host and manage giveaways without Manage Messages. */
  giveawayManagerRoleId: text('giveaway_manager_role_id'),
  /** The role a new giveaway pings unless its host picks another. */
  giveawayPingRoleId: text('giveaway_ping_role_id'),
  /** Whether winners also get a DM (best effort); the channel announcement is the notice. */
  giveawayDmWinners: integer('giveaway_dm_winners', { mode: 'boolean' }).notNull().default(false),
  /** Whether a new giveaway has the loyalty bonus unless its host says otherwise. */
  giveawayLoyalty: integer('giveaway_loyalty', { mode: 'boolean' }).notNull().default(false),
  updatedAt: integer('updated_at').notNull(),
});

export const guildAutoRoles = sqliteTable(
  'guild_auto_roles',
  {
    guildId: text('guild_id').notNull(),
    roleId: text('role_id').notNull(),
    target: text('target', { enum: autoRoleTargets }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.roleId, table.target] })],
);

/** Roles every human member is kept in. */
export const guildAlwaysRoles = sqliteTable(
  'guild_always_roles',
  {
    guildId: text('guild_id').notNull(),
    roleId: text('role_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.roleId] })],
);

/** Channels where games may be played when a guild restricts games. */
export const guildGameChannels = sqliteTable(
  'guild_game_channels',
  {
    guildId: text('guild_id').notNull(),
    channelId: text('channel_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.channelId] })],
);

/** The channels AI chat is limited to; empty means every channel while it is enabled. */
export const guildAiChatChannels = sqliteTable(
  'guild_ai_chat_channels',
  {
    guildId: text('guild_id').notNull(),
    channelId: text('channel_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.channelId] })],
);

/** The only channels (or categories) whose messages can enter the Hall of Fame. */
export const guildHallAllowedChannels = sqliteTable(
  'guild_hall_allowed_channels',
  {
    guildId: text('guild_id').notNull(),
    channelId: text('channel_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.channelId] })],
);

/**
 * `publishing` is a claim made before sending; `removed` is a tombstone for a deleted hall post;
 * `deleting` is a hall post whose original is gone, until Discord confirms its delete.
 */
export const hallStatuses = ['publishing', 'posted', 'removed', 'deleting'] as const;
export type HallStatus = (typeof hallStatuses)[number];

/** One row per inducted message: the claim that keeps it to a single hall post. */
export const hallOfFameEntries = sqliteTable(
  'hall_of_fame_entries',
  {
    guildId: text('guild_id').notNull(),
    /** The source message. */
    messageId: text('message_id').notNull(),
    /** The source channel (a thread's own ID when it was posted in one). */
    channelId: text('channel_id').notNull(),
    /** The parent of that thread (a channel or forum), so deleting it can find the entries. */
    parentChannelId: text('parent_channel_id'),
    authorId: text('author_id').notNull(),
    hallChannelId: text('hall_channel_id').notNull(),
    /** Null until the hall post exists. */
    hallMessageId: text('hall_message_id').unique(),
    status: text('status', { enum: hallStatuses }).notNull().default('publishing'),
    /** Highest distinct reactor count seen; it never falls. */
    peakCount: integer('peak_count').notNull().default(0),
    lastRenderedHash: text('last_rendered_hash'),
    /**
     * JSON array of the ids of the source images the card shows as uploaded files, so a redraw can
     * tell an image it would lose from one that never made it. Null when not known (an adopted card).
     */
    uploadedImages: text('uploaded_images'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.messageId] }),
    index('hall_entries_channel_idx').on(table.channelId),
    index('hall_entries_parent_channel_idx').on(table.parentChannelId),
    index('hall_entries_hall_channel_idx').on(table.hallChannelId),
    index('hall_entries_status_created_idx').on(table.status, table.createdAt),
  ],
);

/** Challenge cards that still need their expiry or terminal display applied. */
export const pendingCoinflipChallenges = sqliteTable('pending_coinflip_challenges', {
  messageId: text('message_id').primaryKey(),
  /** Null on rows written before the live-challenge cap; they are short-lived. */
  guildId: text('guild_id'),
  channelId: text('channel_id').notNull(),
  challengerId: text('challenger_id').notNull(),
  opponentId: text('opponent_id'),
  bet: integer('bet').notNull(),
  side: text('side', { enum: flipSides }).notNull(),
  expiresAt: integer('expires_at').notNull(),
  closedReason: text('closed_reason', {
    enum: ['expired', 'declined', 'cancelled', 'challenger-short'],
  }),
});

export const jobRuns = sqliteTable('job_runs', {
  name: text('name').primaryKey(),
  lastRunAt: integer('last_run_at').notNull(),
});

export const giveawayKinds = ['classic', 'drop'] as const;
export const giveawayStatuses = [
  'scheduled',
  'publishing',
  'open',
  'ended',
  'cancelled',
  'deleted',
] as const;
export const giveawayRoleKinds = ['required', 'blocked', 'bypass', 'bonus'] as const;
export const giveawayWinnerStates = ['won', 'claimed', 'replaced'] as const;
export const giveawayBlockKinds = ['user', 'role'] as const;
export type GiveawayKind = (typeof giveawayKinds)[number];
export type GiveawayStatus = (typeof giveawayStatuses)[number];
export type GiveawayRoleKind = (typeof giveawayRoleKinds)[number];
export type GiveawayWinnerState = (typeof giveawayWinnerStates)[number];

/**
 * One giveaway, numbered per server. Entries are buttons stored in `giveaway_entries`; the card's
 * live state is read back from here, never from Discord. `status` only moves forward:
 * scheduled -> publishing -> open -> ended, or to cancelled or deleted from any live state.
 */
export const giveaways = sqliteTable(
  'giveaways',
  {
    id: integer('id').notNull(),
    guildId: text('guild_id').notNull(),
    channelId: text('channel_id').notNull(),
    messageId: text('message_id').unique(),
    /** A snowflake: the nonce of the post and the start of the history scan that recovers it. */
    creationId: text('creation_id').unique(),
    durationMs: integer('duration_ms'),
    hostId: text('host_id').notNull(),
    prize: text('prize').notNull(),
    description: text('description'),
    /** A drop ends the moment `winner_count` people have entered: first come, first served. */
    kind: text('kind', { enum: giveawayKinds }).notNull().default('classic'),
    winnerCount: integer('winner_count').notNull().default(1),
    /** Shown on the card and never allowed to enter. */
    sponsorId: text('sponsor_id'),
    /** When a scheduled giveaway posts; null once it has. */
    startsAt: integer('starts_at'),
    endsAt: integer('ends_at'),
    status: text('status', { enum: giveawayStatuses }).notNull().default('open'),
    /** Pinged in the setup message that becomes the card, once, so an edit never re-pings. */
    pingRoleId: text('ping_role_id'),
    /** Given to each winner, best effort. */
    winnerRoleId: text('winner_role_id'),
    /** Coins minted for each winner at the draw; null for an ordinary prize. */
    coinPrize: integer('coin_prize'),
    /** Entry requirements (roles are in `giveaway_roles`). */
    minAccountAgeMs: integer('min_account_age_ms'),
    minMemberAgeMs: integer('min_member_age_ms'),
    boostersOnly: integer('boosters_only', { mode: 'boolean' }).notNull().default(false),
    /** Whether a member needs every required role, not any one of them. */
    requireAllRoles: integer('require_all_roles', { mode: 'boolean' }).notNull().default(false),
    /** Whether time in the server and chat activity add to an entrant's weight at the draw. */
    loyalty: integer('loyalty', { mode: 'boolean' }).notNull().default(false),
    /** How long a winner has to press Claim before their place is redrawn; null means no claim. */
    claimWithinMs: integer('claim_within_ms'),
    /** Posts the next giveaway this long after this one opens; null means it runs once. */
    repeatEveryMs: integer('repeat_every_ms'),
    /** Set, in the transaction that queues the next one, when a repeat has been spawned. */
    repeatedAt: integer('repeated_at'),
    accessFailures: integer('access_failures').notNull().default(0),
    entryCount: integer('entry_count'),
    /** Draws so far: 1 after the draw, then one more per reroll or claim expiry. */
    round: integer('round').notNull().default(0),
    /** The last round whose winners were announced in the channel. */
    announcedRound: integer('announced_round').notNull().default(0),
    /** A short fingerprint of the entry pool of the latest draw, shown on the ended card. */
    poolHash: text('pool_hash'),
    drawnAt: integer('drawn_at'),
    /** When the card was last edited, so edits of an old message are spaced out. */
    cardSyncedAt: integer('card_synced_at'),
    /** A giveaway from before button entry: its reactions are imported once, then it is a normal one. */
    legacyReactions: integer('legacy_reactions', { mode: 'boolean' }).notNull().default(false),
    /** Null once the final edit has been delivered or the message is gone. */
    nextSyncAt: integer('next_sync_at'),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.id] }),
    index('giveaways_next_sync_idx').on(table.nextSyncAt),
    index('giveaways_guild_active_idx').on(table.guildId, table.status, table.endsAt),
  ],
);

/** A giveaway's role rules: required, blocked or bypass roles, and bonus-entry roles. */
export const giveawayRoles = sqliteTable(
  'giveaway_roles',
  {
    guildId: text('guild_id').notNull(),
    giveawayId: integer('giveaway_id').notNull(),
    kind: text('kind', { enum: giveawayRoleKinds }).notNull(),
    roleId: text('role_id').notNull(),
    /** Extra entries a member with this role gets; 0 for every other kind. */
    bonus: integer('bonus').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.giveawayId, table.kind, table.roleId] })],
);

/**
 * One member's entry. `entries` is 1 plus any role bonus, fixed at entry; a loyalty bonus is added
 * to it at the draw.
 * `removed_at` is set when staff remove the entrant: the row stays so they cannot enter again,
 * and a removed entry is never counted, listed or drawn.
 */
export const giveawayEntries = sqliteTable(
  'giveaway_entries',
  {
    guildId: text('guild_id').notNull(),
    giveawayId: integer('giveaway_id').notNull(),
    userId: text('user_id').notNull(),
    entries: integer('entries').notNull().default(1),
    enteredAt: integer('entered_at').notNull(),
    /** When they had joined the server, as of entering; null when Discord did not say. */
    joinedAt: integer('joined_at'),
    removedAt: integer('removed_at'),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.giveawayId, table.userId] }),
    index('giveaway_entries_user_idx').on(table.guildId, table.userId),
  ],
);

/**
 * Everyone a giveaway has drawn, replaced ones included, so a reroll never draws them again.
 * `round` is the draw that picked them; `claim_deadline` is set only for a giveaway with a claim
 * window; `dm_at` is stamped before the DM is tried, so a retry never sends it twice.
 */
export const giveawayWinners = sqliteTable(
  'giveaway_winners',
  {
    guildId: text('guild_id').notNull(),
    giveawayId: integer('giveaway_id').notNull(),
    userId: text('user_id').notNull(),
    round: integer('round').notNull(),
    state: text('state', { enum: giveawayWinnerStates }).notNull().default('won'),
    drawnAt: integer('drawn_at').notNull(),
    claimDeadline: integer('claim_deadline'),
    claimedAt: integer('claimed_at'),
    replacedAt: integer('replaced_at'),
    dmAt: integer('dm_at'),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.giveawayId, table.userId] })],
);

/** Members and roles a server never lets into a giveaway (`/settings giveaways`). */
export const giveawayBlocks = sqliteTable(
  'giveaway_blocks',
  {
    guildId: text('guild_id').notNull(),
    kind: text('kind', { enum: giveawayBlockKinds }).notNull(),
    targetId: text('target_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.kind, table.targetId] })],
);

export const pendingScreenings = sqliteTable(
  'pending_screenings',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    joinedAt: integer('joined_at').notNull(),
    gatePending: integer('gate_pending', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.userId] })],
);

/** Servers the bot was removed from; their data is deleted after a grace period. */
export const departedGuilds = sqliteTable('departed_guilds', {
  guildId: text('guild_id').primaryKey(),
  departedAt: integer('departed_at').notNull(),
});

export const moderationActions = [
  'warn',
  'revoke-warning',
  'note',
  'kick',
  'ban',
  'unban',
  'timeout',
  'untimeout',
  'purge',
  'slowmode',
  'lock',
  'unlock',
] as const;

export const moderationCases = sqliteTable(
  'moderation_cases',
  {
    guildId: text('guild_id').notNull(),
    id: integer('id').notNull(),
    interactionId: text('interaction_id').notNull(),
    actorId: text('actor_id').notNull(),
    targetId: text('target_id').notNull(),
    action: text('action', { enum: moderationActions }).notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: ['pending', 'applied', 'failed', 'unknown'] }).notNull(),
    relatedCaseId: integer('related_case_id'),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at'),
    /** Dyno history is visible only while its original channel can still be read. */
    importChannelId: text('import_channel_id'),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.id] }),
    index('moderation_cases_target_idx').on(table.guildId, table.targetId, table.id),
    unique('moderation_cases_interaction_uq').on(table.guildId, table.interactionId),
    index('moderation_cases_related_idx').on(table.guildId, table.relatedCaseId),
  ],
);

/**
 * Corrections of a case's reason, append-only: `moderation_cases.reason` stays as Discord got it,
 * and the highest `edit` is what staff are shown (`moderation/case-edits.ts`).
 */
export const moderationCaseEdits = sqliteTable(
  'moderation_case_edits',
  {
    guildId: text('guild_id').notNull(),
    caseId: integer('case_id').notNull(),
    /** 1, 2, 3 and so on within the case. */
    edit: integer('edit').notNull(),
    actorId: text('actor_id').notNull(),
    reason: text('reason').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.caseId, table.edit] })],
);

/**
 * A ban that Tincazz lifts by itself: one row per banned user, removed when the ban ends, is lifted
 * or replaced by hand. `banReason` is the reason Discord holds for the ban, so a ban replaced while
 * the bot was not watching is left alone.
 */
export const moderationTempBans = sqliteTable(
  'moderation_temp_bans',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    /** The case that set the current expiry. */
    caseId: integer('case_id').notNull(),
    expiresAt: integer('expires_at').notNull(),
    /** When to try next: the expiry, or later after a failed read. */
    nextAttemptAt: integer('next_attempt_at').notNull(),
    banReason: text('ban_reason'),
    /** How this expiry got its ban. Rows from before provenance was recorded are legacy. */
    provenance: text('provenance', { enum: ['written', 'adopted', 'legacy'] })
      .notNull()
      .default('legacy'),
    /** Before the ban read for an adoption, or when the timed ban was sent (not reserved). */
    auditSince: integer('audit_since'),
    /** When Discord confirmed a ban we sent, if it did. */
    confirmedAt: integer('confirmed_at'),
    /** The audit time of this exact ban, when we saw Discord attribute it to this bot. */
    banAuditAt: integer('ban_audit_at'),
    /** Latest external change seen during or after our write, which may have raced it. */
    externalAuditAt: integer('external_audit_at'),
    /**
     * When Discord last refused to show the ban (Ban Members is missing). Staff are told once per
     * server while any row is blocked; cleared once a ban in the server can be read again.
     */
    blockedAt: integer('blocked_at'),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.userId] }),
    index('moderation_temp_bans_next_idx').on(table.nextAttemptAt),
  ],
);

export const escalationActions = ['timeout', 'kick', 'ban'] as const;
export type EscalationAction = (typeof escalationActions)[number];

/**
 * Warning escalation: when a new warning brings a member's active warnings to exactly `warnings`,
 * Tincazz applies `action`. One rule per warning count. `durationMs` is the timeout length or how
 * long a ban lasts; null for a kick or a permanent ban.
 */
export const moderationEscalationRules = sqliteTable(
  'moderation_escalation_rules',
  {
    guildId: text('guild_id').notNull(),
    warnings: integer('warnings').notNull(),
    action: text('action', { enum: escalationActions }).notNull(),
    durationMs: integer('duration_ms'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.warnings] })],
);

/** The prior @everyone permissions of a channel locked by the bot; null means inherit. */
export const moderationChannelLocks = sqliteTable(
  'moderation_channel_locks',
  {
    guildId: text('guild_id').notNull(),
    channelId: text('channel_id').notNull(),
    overwriteExisted: integer('overwrite_existed', { mode: 'boolean' }).notNull(),
    sendMessages: integer('send_messages', { mode: 'boolean' }),
    sendMessagesInThreads: integer('send_messages_in_threads', { mode: 'boolean' }),
    createPublicThreads: integer('create_public_threads', { mode: 'boolean' }),
    createPrivateThreads: integer('create_private_threads', { mode: 'boolean' }),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.channelId] })],
);

/** Users and bots anti-nuke never counts, set by authorized staff. */
export const antinukeTrusted = sqliteTable(
  'antinuke_trusted',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.userId] })],
);

/**
 * Someone anti-nuke quarantined: their staff actions through the bot are refused until
 * `/antinuke restore`, even when none of their roles could be removed.
 */
export const antinukeQuarantines = sqliteTable(
  'antinuke_quarantines',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.userId] })],
);

/**
 * `planned` was never dispatched. `attempted` was recorded at dispatch but has no saved outcome.
 * Legacy `pending` is ambiguous: older versions reserved all roles as pending before any write.
 */
export const antinukeRoleStatuses = [
  'planned',
  'attempted',
  'pending',
  'removed',
  'refused',
  'unknown',
] as const;
export type AntinukeRoleStatus = (typeof antinukeRoleStatuses)[number];

/** The roles a quarantine took (or tried to take) from someone, for `/antinuke restore`. */
export const antinukeQuarantineRoles = sqliteTable(
  'antinuke_quarantine_roles',
  {
    guildId: text('guild_id').notNull(),
    userId: text('user_id').notNull(),
    roleId: text('role_id').notNull(),
    status: text('status', { enum: antinukeRoleStatuses }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.userId, table.roleId] })],
);

export const appealStatuses = ['open', 'accepted', 'denied'] as const;
export type AppealStatus = (typeof appealStatuses)[number];

/**
 * A banned user's appeal of one ban case: at most one per case (the primary key). The row is the
 * claim, inserted before the card is posted; the first staff decision moves it out of `open`.
 */
export const moderationAppeals = sqliteTable(
  'moderation_appeals',
  {
    guildId: text('guild_id').notNull(),
    /** The ban case appealed. */
    caseId: integer('case_id').notNull(),
    userId: text('user_id').notNull(),
    /** The user's appeal, sanitised and bounded. */
    text: text('text').notNull(),
    status: text('status', { enum: appealStatuses }).notNull(),
    /** The destination of the current card or latest posting attempt. */
    channelId: text('channel_id'),
    messageId: text('message_id'),
    /** Identifies the latest posting attempt across restarts. Null for legacy or refused attempts. */
    publishToken: text('publish_token'),
    publishAttemptAt: integer('publish_attempt_at'),
    createdAt: integer('created_at').notNull(),
    decidedBy: text('decided_by'),
    decidedAt: integer('decided_at'),
    /** The optional reason staff gave for a denial, shown to the user. */
    decisionReason: text('decision_reason'),
    /** The unban case an accepted appeal created. */
    unbanCaseId: integer('unban_case_id'),
    /** Whether the user was told the decision by DM; null before it was tried. */
    userNotified: integer('user_notified', { mode: 'boolean' }),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.caseId] }),
    index('moderation_appeals_status_idx').on(table.guildId, table.status),
  ],
);

export const ticketPanelStyles = ['buttons', 'menu'] as const;
export type TicketPanelStyle = (typeof ticketPanelStyles)[number];

/**
 * A ticket panel: a card staff post in a channel, with one button (or menu option) per ticket
 * category. `id` is numbered per server. The message is re-posted when deleted.
 */
export const ticketPanels = sqliteTable(
  'ticket_panels',
  {
    guildId: text('guild_id').notNull(),
    id: integer('id').notNull(),
    channelId: text('channel_id').notNull(),
    /** The posted panel; null until it is first posted. */
    messageId: text('message_id'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    style: text('style', { enum: ticketPanelStyles }).notNull().default('buttons'),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.id] })],
);

export const ticketModes = ['thread', 'channel'] as const;
export type TicketMode = (typeof ticketModes)[number];

/**
 * A kind of ticket offered on a panel ("Support", "Report a member"...): how its tickets open
 * (a private thread in the panel's channel, or a channel under `parentId`), its intake questions
 * and staff roles. `id` is numbered per server.
 */
export const ticketCategories = sqliteTable(
  'ticket_categories',
  {
    guildId: text('guild_id').notNull(),
    id: integer('id').notNull(),
    panelId: integer('panel_id').notNull(),
    /** Order on the panel, lowest first. */
    position: integer('position').notNull(),
    label: text('label').notNull(),
    emoji: text('emoji'),
    description: text('description'),
    mode: text('mode', { enum: ticketModes }).notNull().default('thread'),
    /** The Discord category new ticket channels go under (channel mode); null means none. */
    parentId: text('parent_id'),
    /** Staff-written text shown at the top of each new ticket. */
    welcome: text('welcome'),
    /** Whether a new ticket pings the category's staff roles. */
    pingStaff: integer('ping_staff', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.id] }),
    index('ticket_categories_panel_idx').on(table.guildId, table.panelId),
  ],
);

/** The roles that staff a ticket category: they see its tickets and can claim and close them. */
export const ticketStaffRoles = sqliteTable(
  'ticket_staff_roles',
  {
    guildId: text('guild_id').notNull(),
    categoryId: integer('category_id').notNull(),
    roleId: text('role_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.categoryId, table.roleId] })],
);

export const ticketQuestionStyles = ['short', 'paragraph'] as const;
export type TicketQuestionStyle = (typeof ticketQuestionStyles)[number];

/** A category's intake form: up to five questions asked before its ticket opens. */
export const ticketQuestions = sqliteTable(
  'ticket_questions',
  {
    guildId: text('guild_id').notNull(),
    categoryId: integer('category_id').notNull(),
    /** Order in the form, lowest first. */
    position: integer('position').notNull(),
    label: text('label').notNull(),
    placeholder: text('placeholder'),
    style: text('style', { enum: ticketQuestionStyles }).notNull().default('paragraph'),
    required: integer('required', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.categoryId, table.position] })],
);

export const ticketStatuses = ['opening', 'open', 'closing', 'closed'] as const;

/**
 * One ticket. The row is the claim, inserted (`opening`) before its thread or channel is created,
 * and `creation_id` (the opening interaction's ID) makes a retried open create one ticket. `id` is
 * numbered per server. `category_id` may name a category deleted since. `closing` is a decided close
 * whose transcript, DM and thread or channel are still being dealt with.
 */
export const tickets = sqliteTable(
  'tickets',
  {
    guildId: text('guild_id').notNull(),
    id: integer('id').notNull(),
    categoryId: integer('category_id').notNull(),
    openerId: text('opener_id').notNull(),
    mode: text('mode', { enum: ticketModes }).notNull(),
    /** The ticket's thread or channel; null until it is created. */
    channelId: text('channel_id'),
    /** The ticket's first message, with its staff controls. */
    headerMessageId: text('header_message_id'),
    status: text('status', { enum: ticketStatuses }).notNull(),
    creationId: text('creation_id').notNull().unique(),
    /** The intake form's answers as JSON (`[{ question, answer }]`), sanitised and bounded. */
    answers: text('answers').notNull().default('[]'),
    claimedBy: text('claimed_by'),
    createdAt: integer('created_at').notNull(),
    /** The last message in the ticket, for closing inactive tickets. */
    lastActivityAt: integer('last_activity_at').notNull(),
    closedAt: integer('closed_at'),
    closedBy: text('closed_by'),
    closeReason: text('close_reason'),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.id] }),
    index('tickets_opener_idx').on(table.guildId, table.openerId, table.status),
    index('tickets_channel_idx').on(table.channelId),
    index('tickets_activity_idx').on(table.status, table.lastActivityAt),
  ],
);

/**
 * What AI chat has spent per UTC day, in pico-USD (1 USD = 1e12), so token counts times a price
 * stay exact integers. One global row per day, not per server: the budget is the bot's, so there
 * is no `guild_id` and the table is not in `guildTables`.
 */
export const aiChatBudget = sqliteTable(
  'ai_chat_budget',
  {
    /** The UTC day, `YYYY-MM-DD`. */
    day: text('day').primaryKey(),
    /** Settled spend plus the worst case of calls still in flight. */
    spent: integer('spent').notNull().default(0),
    /** Whether the one "out of budget" reply of the day was claimed. */
    noticeSent: integer('notice_sent', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [check('ai_chat_budget_spent_non_negative', sql`${table.spent} >= 0`)],
);

/**
 * Recent AI chat turns, so a reply to the bot's answer continues that exchange. One row per
 * answer, keyed by the answer's message ID: `parent_id` points at the answer the question replied
 * to, which is how a chain is walked. Rows are pruned after `aiChat.memory.ttlMs`.
 */
export const aiChatTurns = sqliteTable(
  'ai_chat_turns',
  {
    /** The bot's answer message ID. */
    replyId: text('reply_id').primaryKey(),
    guildId: text('guild_id').notNull(),
    channelId: text('channel_id').notNull(),
    /** Who asked. */
    userId: text('user_id').notNull(),
    /** The answer this question replied to, or null for a question that started the chain. */
    parentId: text('parent_id'),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    createdAt: integer('created_at').notNull(),
    /**
     * The member's message the answer replied to, so deleting it deletes the answer and editing it
     * answers again; null for a question asked through an interaction (`/explain`).
     */
    questionId: text('question_id'),
  },
  (table) => [
    index('ai_chat_turns_created_at_idx').on(table.createdAt),
    index('ai_chat_turns_question_idx').on(table.questionId),
    index('ai_chat_turns_parent_idx').on(table.parentId),
    /** The asker's latest turn in a channel (`latestTurn`). */
    index('ai_chat_turns_asker_idx').on(
      table.guildId,
      table.channelId,
      table.userId,
      table.createdAt,
    ),
  ],
);

/**
 * Personal reminders (`/remind`). A DM reminder has no `guild_id`, so it outlives the server it
 * was set in; a channel reminder has both `guild_id` and `channel_id`. IDs are never reused, so an
 * old button cannot reach a new row.
 */
export const reminders = sqliteTable(
  'reminders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The owner, the only person the delivery pings. */
    userId: text('user_id').notNull(),
    /** Up to 500 characters; empty only when `source_url` is set. */
    text: text('text').notNull(),
    /** Jump link of the message a "Remind me" was set on; never that message's text. */
    sourceUrl: text('source_url'),
    target: text('target', { enum: ['dm', 'channel'] }).notNull(),
    guildId: text('guild_id'),
    channelId: text('channel_id'),
    /** The scheduled fire, never moved by retries. */
    dueAt: integer('due_at').notNull(),
    /** When the timer next handles the row; null when it is not pending. */
    nextTryAt: integer('next_try_at'),
    /** Null for a one-off. */
    intervalMs: integer('interval_ms'),
    status: text('status', { enum: ['pending', 'delivered', 'failed'] })
      .notNull()
      .default('pending'),
    /** Transient failures of the current fire. */
    tries: integer('tries').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    /** The last delivery; drives pruning. */
    firedAt: integer('fired_at'),
  },
  (table) => [
    index('reminders_next_try_idx').on(table.nextTryAt),
    index('reminders_user_status_idx').on(table.userId, table.status),
  ],
);

/**
 * How often each member did a social action (`/act`) to another in a server: one row per server,
 * actor, target and action. A self-action has the same actor and target. `updated_at` is the last
 * time it was counted, which spaces counts out (`socialLimits.countCooldownMs`).
 */
export const socialActions = sqliteTable(
  'social_actions',
  {
    guildId: text('guild_id').notNull(),
    fromUserId: text('from_user_id').notNull(),
    toUserId: text('to_user_id').notNull(),
    action: text('action').notNull(),
    count: integer('count').notNull().default(0),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.fromUserId, table.toUserId, table.action] }),
    index('social_actions_guild_to_idx').on(table.guildId, table.toUserId),
  ],
);

export const rolePanelStyles = ['buttons', 'menu'] as const;
export type RolePanelStyle = (typeof rolePanelStyles)[number];

/** `any`: a member may hold any number of the panel's roles. `one`: picking one swaps the others. */
export const rolePanelModes = ['any', 'one'] as const;
export type RolePanelMode = (typeof rolePanelModes)[number];

/**
 * A posted card members pick their own roles from (`/rolepanels`). `id` is numbered per server and
 * can be used again after a delete, so a press also has to come from `message_id`, the current card.
 * What members picked is not stored: Discord knows who has which role.
 */
export const rolePanels = sqliteTable(
  'role_panels',
  {
    guildId: text('guild_id').notNull(),
    id: integer('id').notNull(),
    channelId: text('channel_id').notNull(),
    /** Null until posted. */
    messageId: text('message_id'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    style: text('style', { enum: rolePanelStyles }).notNull().default('buttons'),
    mode: text('mode', { enum: rolePanelModes }).notNull().default('any'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.id] }),
    index('role_panels_channel_idx').on(table.channelId),
  ],
);

/**
 * The roles a panel offers. The key is the server and role, so a role is on one panel at most:
 * otherwise a second panel would let members around an "only one" panel.
 */
export const rolePanelRoles = sqliteTable(
  'role_panel_roles',
  {
    guildId: text('guild_id').notNull(),
    roleId: text('role_id').notNull(),
    panelId: integer('panel_id').notNull(),
    /** Order on the panel, lowest first. */
    position: integer('position').notNull(),
    label: text('label').notNull(),
    emoji: text('emoji'),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.roleId] }),
    index('role_panel_roles_panel_idx').on(table.guildId, table.panelId),
  ],
);
