# gamba: slot spins, odds and the pot

Spin logic, odds and payouts (tuned to a ~1% house edge), the pot, bet parsing, the reel emojis
(application emojis found by name at startup, Unicode fallback), result cards and the shared
`spin()` flow used by commands and buttons (every spin is a wager, default 1, settled before the
result is shown, with no animation). Button presses update their card in place, with no lock, so
one card can accept overlapping spins. Button state lives in `custom-ids.ts`.

## Where to change things

Changing odds: `config.ts` (also `src/features/dice/config.ts` for dice), then the `*-evaluate`
tests, `docs/games.md` and the help cards. The payout and volatility rules are in the root
"Economy and games".

## Discord notes

Manage Roles is required for gamba jackpot roles (`?gamba`, `/gamba` and the Spin again/Double
buttons); see the root "Discord and Sapphire notes".
