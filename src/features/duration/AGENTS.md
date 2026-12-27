# duration: the shared duration parser

Pure functions, no Discord and no database. Every parser returns milliseconds, or `null` for text
it does not accept; none throws.

- `parse.ts`: `parseDuration` reads **one** number and one unit (`30m`, `12 hours`, `2w`) and
  refuses a combination such as `1h30m`. `durationUnits` holds the unit names per family (second
  to week) and `durationText` writes a length back in the largest unit it fills exactly.
- `compound.ts`: `parseCompoundDuration` reads a sum (`1h30m`, `2d 4h`), each unit family at most
  once; `splitDurationPrefix` takes a leading duration off a longer text (`?remind 2d 4h stretch`).
  Used by reminders and by the giveaway options that take a combination; moderation durations stay
  single-unit.
- `moderation.ts`: `parseModerationDuration` with the bounds of a timeout, a timed ban,
  slowmode and a raid pause (`moderationDurations`) and the hint shown for each (`moderationDurationHints`).
  Slowmode also takes `off` and a bare number of seconds.

## Rules

- The parser has no defaults: each caller passes its own `DurationRules` (the unit names it
  accepts, `minMs`, `maxMs`, and the `maxDigits`, `maxLength` and `gap` limits), kept in that
  feature (`giveaways/inputs.ts`, `reminders/config.ts`). Build `units` from `durationUnits`, so a
  unit name means the same everywhere.
- Do not add a second parser in a feature, and do not make `parseDuration` accept combinations:
  what a command accepts is decided by which function its feature calls.
- A user-facing bound is said in the caller's hint text and its doc; change them together.
- Both parsers are fuzzed (`test/fuzz-duration.test.ts`, `test/fuzz-duration-compound.test.ts`):
  extend those for a new rule field or unit.
