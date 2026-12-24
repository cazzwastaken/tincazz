# coinflip: challenge games with a rake

Rake, flips, `cf:*` custom IDs, transactional settlement, and challenge cards persisted until
closed so their original expiry survives restarts. A solo flip's card has Flip again; only a
challenge's result card has Rematch, which is single-use.

A flip against the bot (`settleBotFlip` in `play.ts`) settles with `settleStake` and runs through
`runAnimatedGame`. An accepted challenge is the one game path that does neither: `settleChallenge`
moves two players' stakes, so it calls `debit` twice and `credit` once in its own transaction, and
the handler (`interaction-handlers/coinflip-buttons.ts`) plays the result on the challenge card
itself.
