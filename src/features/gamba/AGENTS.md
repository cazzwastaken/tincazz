# gamba: slot spins, odds and the pot

Spin logic, odds and payouts (tuned to a ~1% house edge), the pot, bet parsing, the reel emojis
(application emojis found by name at startup, Unicode fallback), result cards and the shared
`spin()` flow used by `/gamba` and the buttons (`?gamba` builds its own text over the same
`settleLoggedSpin` step) (every spin is a wager, default 1, settled before the
result is shown, with no animation). Button presses update their card in place, with no lock, so
one card can accept overlapping spins. Button state lives in `custom-ids.ts`. The card never waits
for the jackpot role request (an interaction expires after 3 seconds); the announcement and the log
line do.

The reel roll and its odds (`spinGamba`, `isJackpot`, `threeOfAKindOdds`) are in `reels.ts`.
`index.ts` only re-exports: files in this folder import from each other, never from `./index.js`
(that made import cycles).

## Where to change things

Changing odds: reel weights in `outcomes.ts`, payouts and the pot in `config.ts` (also `src/features/dice/config.ts` for dice), then the `*-evaluate`
tests, `docs/games.md` and the help cards.

- Payouts (`payoutBps` in `config.ts`) target a ~99% return before the pot, a ~1% house edge.
  `test/gamba-evaluate.test.ts` enumerates every draw and fails outside 98.5-99.5%: keep it in
  range when changing payouts, odds or reels. It also checks that a spin loses on average at every
  bet however big the pot is, through `pot.maxWinPerBet`: adding a pot-paying tier or raising a cap
  must keep (jackpot cap + sum of the other caps weighted by their odds) under the house edge.
- Keep gamba low-volatility. Players went broke within a daily's worth of spins when a third of the
  return sat in rare triples, so most of it now sits in the common pairs (yt pair 2x), and the
  jackpot's real prize is the pot and the role. Do not move return back into rare tiers to make a
  headline multiplier bigger.

## Discord notes

`/settings jackpot set|clear` is handled in `jackpot-command.ts`. Manage Roles is required for gamba jackpot roles (`?gamba`, `/gamba` and the Spin again/Double
buttons); the bot's highest role must sit above it (`src/features/roles/AGENTS.md`).
