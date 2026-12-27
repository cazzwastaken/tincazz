# shop: what coins buy

`/shop` and `?shop`: one card, redrawn in place by its `sh:*` controls (owner only,
`interaction-handlers/shop-components.ts`, which calls `interactions.ts`). The slash form is
private, the prefix form public. It is not a game, so like `/balance` and `/daily` it works in every
channel (`gameChannelDenied` is for games).

- `config.ts`: prices and limits. `minPrice` (500) stays above the largest bailout (375 per 30
  minutes), or a bailout would buy items outright.
- `offer.ts`: `Offer`, the price and state token a Buy button carries.
- `freeze.ts`: the streak freeze (`wallets.streak_freeze`). The daily claim uses it up; the rule is
  `streakState` in `economy/streak.ts`, never a copy of it.
- `catalogue.ts`: the accents, titles and badges, a fixed list. IDs are stored: never rename or
  reuse one. An ID that is no longer listed is ignored when shown (`equippedLook`), never an error.
- `cosmetics.ts`: buying (`shop_cosmetics`, one row per item), wearing one of each kind, and
  `equippedLook`, which the `/balance` and `/stats` commands pass to their cards. Those features
  take a `PlayerLook` (`ui`) and never import the shop, which imports them.
- Role shop: `role-store.ts` (rows, `shopRoleTaken`), `role-purchase.ts` (the coin transactions),
  `role-checks.ts` (which roles can be sold), `role-buy.ts` (the press), `role-timer.ts` (unclear
  purchases and expiry), `role-outcome.ts` (settling and its logs), `settings-command.ts`
  (`/settings shop`), `cleanup.ts` (deleted roles).
- `cards.ts` draws every page from the database, so a redraw after any press shows the truth.

## Role purchases

`pending` (paid) becomes `active` (the member has the role) or `refunded`; `active` becomes `ended`.
`buyRole` reads the member and roles fresh, commits the debit with a `pending` row, asks Discord
once, then settles. What each stop leaves:

- After the debit, before or during the request: a `pending` row. `startShopRoleTimer` reads the
  member at startup: role there, `active`; absent, refunded.
- A definite refusal: refunded at once. Any other error: the timer reads the member after
  `settleAfterMs`. Never guess, and never send the role again.
- Role given, row not saved: the same read finds the role.

Rules:

- A refund only happens through `refundPurchase`, which moves `pending` on in the same transaction.
- `next_try_at` is when the timer looks at a row; null means never. The dispatch guard moves it on
  as the request starts, so the timer never reads before that request can land.
- **A member read only counts for a purchase that did not change during it.** Read the purchase
  first, then the member, then compare: `buyRole` refuses, and the timer looks again later. A press
  never ends or replaces a purchase whose time is up; only the timer does, since its request may be
  on its way.
- Taking a role back is repeated until it works (it is harmless twice). Without Manage Roles it
  waits an hour, and staff are told once per role (`blocked_at`).
- A role anti-nuke holds back counts as given, and its expiry waits.
- Leaving ends purchases without a refund (`member-leave` listener). Finished rows stay until the
  wallet is purged: the offer token names the last one.
- `role-store.ts` must not import a feature: `gate`, `settings`, `roles`, `gamba`, `giveaways`,
  `role-panels` and `tickets` import it. A new feature that hands out roles asks `shopRoleTaken`, and
  `shopRoleConflict` in `role-checks.ts` asks it back.

## Rules

- No title or badge may look like staff, an official role or a verified mark, and none may be text
  a user wrote.
- Everything sold is a sink: the whole price is burned with a reason of its own
  (`shop_*` in `ledgerReasons`). Never pay part of it into the pot, and keep these reasons out of
  `gamblingReasons`, or cashback would refund purchases.
- **Two presses.** The first shows the price and the balance after; only the Buy button on that
  page charges. The purchase works the offer out again inside its transaction and refuses unless
  `sameOffer`: the token must change whenever the same press would mean something else (bought
  again, renewed, edited).
- The check, `debit` and what was bought are one synchronous transaction. Refusals are `ShopError`
  or `InsufficientFundsError`, never a partial write. The card is edited after the commit.
- A new thing to sell needs its op in `test/fuzz-economy.test.ts`, its label in
  `ledgerReasonLabels`, `docs/games.md`, and, when stored in a table, `guildTables` and
  `purgeWallet`.
- The freeze price stays above what saving a capped streak is worth to someone who takes one bailout
  a day. That is an assumption: a bailout opens every 30 minutes, and with two or more a day the
  saved bonus is worth more than the price. It is still no coin loop, because a freeze never pays
  more than claiming every day does for free. `test/shop-freeze.test.ts` checks both.
