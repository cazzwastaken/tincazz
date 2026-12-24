# animation: shared frame playback for games

Per-channel frame budget, per-card update lock, display adapters for slash, button and prefix, the
`GameSurface` interaction/prefix pair and `runAnimatedGame` (settle, error text, show, and a lock
for existing card updates), used by every game except an accepted coinflip challenge
(`src/features/coinflip/AGENTS.md`).

## Where to change things

A game runs through `runAnimatedGame` with a `GameSurface`, and does one transactional settle in
its own feature using `settleStake` (bet, then payouts) from `src/features/economy/`. Do not
hand-roll the bet and payout ledger steps. The other steps of adding a game are in the root
"Where to change things".
