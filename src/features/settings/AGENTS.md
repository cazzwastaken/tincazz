# settings: per-guild settings and /settings show

Per-guild settings store: the command prefix (`prefix.ts`: `parsePrefix`, the store and
`serverPrefix`, a leaf module every feature may import; `/settings prefix` in `prefix-command.ts`),
log channels, auto-roles, game channels (unrestricted by default; once
restricted, an empty list pauses games until an admin allows a channel or resets the restriction;
`gameChannelDenied` gates game commands and buttons), their cards and role assignment, and
`/settings show`: `view.ts` builds the view, `cards.ts` holds the section registry (overview with
problems first, then Logs, Moderation, Protection, Members and roles, Games and community (giveaway
settings included, from `features/giveaways/settings.ts`), each line naming its command) and
`st:section` is the menu's ID. A deleted role is cleared from every setting that names it in the
`role-delete` listener (giveaway manager, ping and blocked roles included), each logged as
`setting_auto_cleared`.

## The cached settings row

`cache.ts` `cachedGuildSettings(db, guildId)` is an in-memory copy of a server's whole
`guild_settings` row (frozen; a leaf module, importable from any feature's store). The reads that
run on every message or reaction use it: `storedPrefix` / `serverPrefix`, the honeypot's
`honeypot()` / `isHoneypotChannel` and `hallSettings`. Give a new per-message, per-reaction or
per-interaction read of `guild_settings` the same treatment instead of a query.

- Nothing invalidates it by hand. `watchRowChanges` (`src/db/row-changes.ts`) puts TEMP triggers
  on the table that drop a server's copy on every insert, update and delete, whoever writes
  (another feature's store, a transaction, `purgeGuild`, raw SQL in a test). So a writer of
  `guild_settings` needs no extra call, but every write must go through the bot's own connection
  (`container.db` or a transaction of it): a second connection or another process writing the file
  is not seen until a restart.
- Copies are kept per database object. A read through a transaction object, or while a transaction
  is open, goes to the table and is not kept, so a rollback leaves nothing stale. Never store a
  value into the cache from a writer (write-through): only reads outside a transaction fill it.
- Only `guild_settings` is covered. A hot read of another table (`guild_game_channels`, say) needs
  its own `watchRowChanges` copy, with the same rules. `test/settings-cache.test.ts` checks all of
  this.

## Command conventions

`/settings` configures, the top-level moderation commands act. Subcommands use `set`/`clear` for a
single value and `add`/`remove` for a list. Deliberate exceptions, each changing one value of a
feature that is already set up:

- `halloffame allow`/`disallow` (`halloffame add` would read like `set`) and `halloffame threshold`
- `games reset`, `logs messages`, `moderation dm`, `gate age` and `import dyno`
- `aichat set enabled:` and `aichat context enabled:` (on/off switches)
- `aichat prompt` (a form; submitting it empty clears)
- `aichat bypass role:` (no role clears, since `aichat set` is the on/off switch)
- `honeypot rename` (an action on the channel, not a stored value) and `honeypot rotate every:`
  (`off` is the clear)
- `giveaways block`/`unblock` (`giveaways add` would read like adding a giveaway) and
  `giveaways blocked` (lists the blocklist, so it stays open in an anti-nuke quarantine like
  `show`)

## A new setting

It gets a line, naming the command that changes it, in a `settingsSections` section (`cards.ts`),
and its problems in that section's `problems` so the overview lists them first. Keep
`test/settings-card.test.ts`'s maximal configuration under 4000 characters per section. A line
outside the logs section also gets a `groupDetails` entry (`features/setup/cards.ts`) for its
`/setup` page; `test/setup-cards.test.ts` checks it.

## Screening

Membership screening and the join gate (`screening.ts`, `screening-store.ts`): a join that still
needs roles gets a row keyed by server, user and join time: `gatePending` while the gate's age
check has not decided, otherwise until Discord reports the member passed screening. The join
listener, the `member-screening.ts` listener and the hourly `pending-screenings` job call
`finishScreening`, which settles a pending gate first, then gives auto-roles once
`member.pending === false` (always-roles on the join and retry paths). The row is deleted once
auto-roles are assigned, or when the member left or rejoined (a different join time), so a
completion missed while the bot was offline is finished by the next hourly run.
