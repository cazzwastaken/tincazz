# dice: 2d6 calls and payouts

2d6 calls and payouts (tuned to a 99% return), the edge into the pot, the single-transaction
settle, `dc:*` custom IDs (Roll again, Double, Change call), the prefix parser, cards, frames and
the sharp-drawn dice pictures (`render.ts`, glyph fallback).

## Where to change things

Changing odds: `config.ts` (`returnBps`), then `test/dice-evaluate.test.ts`, `docs/games.md` and
the help cards. Payouts (`returnBps`) return 99%; `test/dice-evaluate.test.ts` fails outside
98.5-99.5%.
