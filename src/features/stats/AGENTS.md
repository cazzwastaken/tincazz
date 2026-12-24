# stats: profiles, recent plays and leaderboards

Read-only. Nothing here inserts, updates or deletes: the numbers are written by the games and the
economy (`wallets`, `player_stats`, `flips`, `rolls`), and this folder only queries them and
builds the cards for `/stats`, `/leaderboard` and the rank on `/balance`.

- `config.ts`: `leaderboardCategories`, `categoryLabels`, the page size and the extra words a
  prefix command accepts (`categoryWords`, read by `parseLeaderboardCategory`).
- `leaderboard.ts`: `leaderboardPage` and `leaderboardRank` (one `source` per board).
  `profile.ts`: `playerProfile`. `recent.ts`: `recentPlays`. `cards.ts`: the cards.
- `custom-ids.ts`: `lb:page:<owner>:<category>:<page>` and `lb:cat:<owner>`. The owner is in the
  ID and `interaction-handlers/leaderboard-components.ts` refuses anyone else's click, so a board
  is paged only by the member who opened it. `decodeLeaderboardId` returns `undefined` for
  anything it cannot read (`test/fuzz-custom-ids.test.ts`).

## Rules

- **Departed members never rank.** Every `source` carries a `present` condition (`departed_at`
  is null, through `playerPresent` for the `player_stats` boards), and `playerProfile` reads a
  departed wallet as no profile. A new board or card must filter the same way
  (`src/features/members/AGENTS.md`).
- A board lists only values above 0, ties go to the lower user ID compared as a number, and
  `leaderboardRank` must agree with the order of `leaderboardPage`.
- The coinflip board counts flips against the bot only (`botFlipWon`, `botFlipWagered`): flips
  between players only trade coins, so two accounts could farm it
  (`test/stats-wash-trading.test.ts`).
- **The page count is cached** per database, server and category for `leaderboardTotalTtlMs`
  (30 seconds), so paging does not count the board on every press. A remembered count that leads
  to an empty page is counted again; keep that when changing the query.
- **Indexes**: the coins board reads its count, a rank and a page from `wallets_guild_balance_idx`
  alone (a test checks the query plan says `COVERING INDEX`), and the biggest-win, jackpots and
  spins boards have one index each on `player_stats`. Keep `leaderboardRank` as two range counts,
  not one `or`: that made SQLite read every wallet of the server.

## Adding a board

Add the name to `leaderboardCategories` and its label to `categoryLabels` (the slash choices and
the card's select menu are built from them), a `source` case in `leaderboard.ts`, any short words
for the prefix form in `categoryWords`, the value format in `leaderboardCard` (`signed` for a net,
`coins` otherwise), an index in `src/db/schema.ts` when the value is a plain column, the boards
table in `docs/games.md`, and the `/help` coins page if its examples should name it. Tests:
`test/stats-leaderboard.test.ts`, `test/fuzz-leaderboard-category.test.ts`.
