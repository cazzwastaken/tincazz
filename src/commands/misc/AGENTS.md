# commands/misc: game commands

Games: `?gamba` / `/gamba`, `?coinflip` / `/coinflip` (aliases `?cf`, `?flip`), `?dice` / `/dice`
(alias `?roll`). The "Coinflip challenge" user context menu sends a default-bet challenge. Games
run through `runAnimatedGame` (see `src/features/animation/AGENTS.md`) behind `gameChannelDenied`.
