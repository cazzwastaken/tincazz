# economy: wallets, the ledger and the faucets

The only code that changes balances (`features/guilds` `purgeGuild` deletes a departed server's
wallets and ledger; `prune.ts` removes a departed member). Wallets are created with the starting
balance and a `start` row (`wallets.ts`); `credit` and `debit` (`ledger.ts`) change a balance and
append its ledger row together; `settleStake` takes a game's bet and then pays its payouts in one
transaction. Faucets: `daily.ts` (with `cashback.ts`), `collect.ts`, `bailout.ts`, `chat.ts`. The
ledger's `chat` rows are also the message counts of the giveaway loyalty bonus
(`giveaways/loyalty.ts`): never prune or re-date them.
`admin.ts` is `/eco` give and take, `giveaway.ts` a giveaway's coin prize (`creditGiveawayPrize`,
called inside the draw's transaction, or the one of the entry that fills a drop), `history.ts`
the player-visible `/coins history`, and
`rounding.ts` unbiased whole-coin rounding (coinflip rake, dice).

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
- Every balance change has its ledger row, so `test/support/ledger.ts` can rebuild each balance from
  the ledger.
- Logging never blocks or fails a coin move: emit after the transaction commits.
