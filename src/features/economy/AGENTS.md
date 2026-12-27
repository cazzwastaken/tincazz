# economy: wallets, the ledger and the faucets

The only code that changes balances (what coins buy is in `features/shop`, which spends through
`debit`; `features/guilds` `purgeGuild` deletes a departed server's
wallets and ledger; `prune.ts` removes a departed member). Wallets are created with the starting
balance and a `start` row (`wallets.ts`); `credit` and `debit` (`ledger.ts`) change a balance and
append its ledger row together; `settleStake` takes a game's bet and then pays its payouts: it opens no
transaction, so call it inside the game's own `db.transaction`. Faucets: `daily.ts` (with `cashback.ts`), `collect.ts`, `bailout.ts`, `chat.ts`. The
ledger's `chat` rows are also the message counts of the giveaway loyalty bonus
(`giveaways/loyalty.ts`): never re-date them, and delete old ones only as `retention.ts` does.

`retention.ts` is the daily `history-prune` job (periods in `config.ts` `retention`): old spins,
rolls, flips and ledger rows go, in bounded batches; `player_stats` keeps the totals. Of a member's
`chat` rows before both the cutoff and `oldestLoyaltyOpening`, the newest `messagesTarget` stay, so
bonuses are unchanged (raising that target cannot bring pruned rows back). Play tables are pruned
from the lowest id and the ledger is skipped while its first row is not old, so rows must be
inserted in time order. Past that, one statement per `memberBatch` wallets flags those with rows to
delete (`walletsToPrune`); only they get statements of their own, so keep it on the indexes.
`chat.ts` `rewardChat` runs on every message, so it remembers in memory when each member was last
paid and answers inside the cooldown without a query. The wallet's `last_chat_reward_at` stays the
truth: the memory holds committed values only, is filled from the wallet when it has no entry
(after a restart), and `watchRowChanges` (`src/db/AGENTS.md`) drops an entry when anything deletes
the wallet or writes that column.
`admin.ts` is `/eco` give and take, `giveaway.ts` a giveaway's coin prize (`creditGiveawayPrize`,
called inside the draw's transaction, or the one of the entry that fills a drop), `history.ts`
the player-visible `/coins history`, and
`rounding.ts` unbiased whole-coin rounding (coinflip rake, dice).

`streak.ts` `streakState` is the one rule for the daily streak, streak freeze included: the claim,
the bailout bonus, `/stats` and the reminder all ask it. Never compare claim days anywhere else.

`claims.ts` `runClaim` is the one claim path of the slash commands, `?daily` / `?collect` /
`?bailout` and the daily card's Collect button. `player-arg.ts` `playerArg` reads whose card
`?balance` and `?stats` show: the caller only when no argument is given, else a refusal for someone
it cannot find or a bot. `custom-ids.ts` has the daily card's `eco:*` button IDs
(owner only, handled by `interaction-handlers/economy-buttons.ts`). `daily-reminder.ts` is its
Remind me button: one DM reminder through `saveReminder`, due at the next UTC midnight, worked out
from the wallet (never the card) and not duplicated per server and day. It is not exported from
`index.ts`, so the economy core does not load the reminders feature.

## Where to change things

- Amounts, cooldowns and caps: `config.ts`, then the `/help` coins page (built from it, but check the
  prose) and `docs/games.md`.
- A new way to earn or spend: its own ledger reason (`ledgerReasons` in `src/db/schema.ts`, so a
  migration), a function here that writes in one transaction, an op in `test/fuzz-economy.test.ts`
  and, for a faucet, a cooldown or rate check in `expectCooldownsHeld`. Consider an economy log
  event, sent after the transaction commits. A label in `ledgerReasonLabels` (`cards.ts`) names it
  in `/coins history`.
- Giveaway prizes (`giveaway` reason, `ref` = the giveaway) are staff-funded coins minted for each
  winner: not a faucet (no cooldown; the fuzz op checks it moves none) and not gambling, so they
  stay out of `gamblingReasons` and cashback.
- Cashback refunds a share of yesterday's net gambling loss, capped at `stakeShareBps` of that
  day's stakes. Keep that share under every game's edge per coin staked:
  `test/economy-cashback.test.ts` checks it against dice, the coinflip rake and gamba at its seed
  pot. A refund on losses alone makes high-variance betting pay.

## Invariants

- Coin amounts and timestamps are integers; a balance never goes below 0 (a database check).
- Every balance change writes its ledger row. Within `retention.ledgerDays` every row is kept, so a
  wallet active then has its balance as its newest `balance_after`; the sum of all deltas
  (`test/support/ledger.ts`) equals the balance only while nothing has been pruned. Never derive a
  balance or a lifetime total from the history tables.
- Logging never blocks or fails a coin move: emit after the transaction commits.
