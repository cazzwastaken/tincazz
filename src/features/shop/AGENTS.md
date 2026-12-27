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
- `cards.ts` draws every page from the database, so a redraw after any press shows the truth.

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
- The freeze price must stay above what saving a capped streak is worth.
  `test/shop-freeze.test.ts` works that out from the economy config and fails when a faucet change
  makes the freeze pay.
