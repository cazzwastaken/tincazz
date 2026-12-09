# animation: shared frame playback for games

Per-channel frame budget, per-card update lock, display adapters for slash, button and prefix, the
`GameSurface` interaction/prefix pair and `runAnimatedGame` (settle, error text, show, and a lock
for existing card updates), used by every game.

## Where to change things

Adding a game (see the root "Where to change things"): the game runs through `runAnimatedGame`
with a `GameSurface`, and does one transactional settle in its own feature using `settleStake`
(bet, then payouts) from `src/features/economy/`. Do not hand-roll the bet and payout ledger steps.
