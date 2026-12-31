# settings: per-guild settings and /settings show

Per-guild settings store: the command prefix (`prefix.ts`: `parsePrefix`, the store and
`serverPrefix`, a leaf module every feature may import; `/settings prefix` in `prefix-command.ts`),
log channels (`/settings logs` in `logs-command.ts`, over the writes `/setup` shares in
`log-settings.ts`), auto-roles (`autorole-command.ts`), game channels (`games-command.ts`;
unrestricted by default; once restricted, an empty list pauses games until an admin allows a
channel or resets the restriction; `gameChannelDenied` gates game commands and buttons), their cards and role assignment, and
`/settings show`: `view.ts` builds the view, `cards.ts` holds the section registry (overview with
problems first, then Logs, Moderation, Protection, Members and roles (role panels included), Games and community (giveaway
settings included, from `features/giveaways/settings.ts`) and Tickets, each line naming its command) and
`st:section` is the menu's ID.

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
- `aichat set enabled:`, `aichat context enabled:`, `aichat serverinfo enabled:` and
  `logs joins enabled:` (on/off switches)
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

Its subcommands are handled in the feature that owns the value, never in
`commands/admin/settings.ts`, which only builds the options and maps group and subcommand names to
handlers in its `handlers` table:

- One signature: `(interaction, deps: SettingsDeps)` (`SettingsHandler`, both in `deps.ts`; `db`
  and a `logger`). A handler takes nothing else; one that needs a clock or randomness in tests
  extends the type with optional fields (`HoneypotSettingsDeps`). `import dyno` is the exception:
  it is dispatched before the Manage Server and quarantine checks.
- One file name: a feature's `/settings` handlers are in `features/<name>/settings-command.ts`
  (never `settings.ts`, which is a store where it exists). A feature that handles several groups
  names each file after its group, `<group>-command.ts` (`escalation-command.ts`, and here
  `prefix-command.ts`, `logs-command.ts`, `autorole-command.ts`, `games-command.ts`;
  `gamba/jackpot-command.ts`). `/settings alwaysrole` is in `roles/commands.ts` with `/role`.
- A setting that makes the bot hand out a role also asks `gateRoleTaken` and `shopRoleTaken`.
- A subcommand that only reads is added to the quarantine exemption in `chatInputRun`.
- `test/settings-registration.test.ts` snapshots the registered command: update it with
  `pnpm test test/settings-registration.test.ts -u` in the commit that changes an option.

## Deleted channels and roles

`cleanup.ts` is the registry of what happens to stored IDs when a channel or role is deleted. The
`channel-delete` and `role-delete` listeners only walk it and send the notices
(`setting_auto_cleared`). A feature that stores a channel or role ID exports a `ChannelCleanup` or
`RoleCleanup` from its `cleanup.ts` (each names the `table.column`s it clears) and adds it to the
list; do not edit the listeners.

- `channelCleanups` run in order in one transaction and must not touch Discord; their notices are
  sent in the same order after the commit (a `detail` function is read then). `channelFollowUps`
  (tickets) run after that with their own transactions and log lines.
- `roleCleanups` run in order, each on its own, with its notices sent before the next one runs.
- `test/settings-cleanup.test.ts` fails for a `*channel_id`, `parent_id` or `*role_id` column that
  no cleanup names (or that its `notCleared` list does not explain), and checks that each cleanup
  really removes the ID from the columns it names.

## Screening

Membership screening and the join gate (`screening.ts`, `screening-store.ts`): a join that still
needs roles gets a row keyed by server, user and join time: `gatePending` while the gate's age
check has not decided, otherwise until Discord reports the member passed screening. The join
listener, the `member-screening.ts` listener and the hourly `pending-screenings` job call
`finishScreening`, which gives auto-roles once `member.pending === false` (always-roles on the
join and retry paths). The join listener settles the gate's decision itself; only the hourly job
passes `retryGate`, which makes `finishScreening` settle a gate still pending first. The row is deleted once
auto-roles are assigned, or when the member left or rejoined (a different join time), so a
completion missed while the bot was offline is finished by the next hourly run.
