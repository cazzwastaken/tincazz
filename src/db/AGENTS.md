# db: SQLite schema and openDatabase

The Drizzle schema (`schema.ts`) and `openDatabase`, exposed as `container.db`. `backup.ts` has
the snapshots (`pre-migrate-*` with `VACUUM INTO` before a migration, which refuses to start when
it cannot be written; `daily-*` from the scheduler with the paged online backup, which does not
stall the gateway) and their pruning. Rules for changing the schema
are in the root "Database".

Deleted rows are zeroed in the database file (`secure_delete`, set in `configureConnection`), and
`compactDatabase` empties the write-ahead log, which still held them. It runs `VACUUM` only when
over `compactFreeShare` of the file is free pages: a `VACUUM` rewrites the whole database on the
event loop, so never run one on a timer or after every delete. The file otherwise keeps its size
and later writes reuse the free pages.

`row-changes.ts` `watchRowChanges` reports every row a connection inserts, updates or deletes in
one table through TEMP triggers (nothing in the schema, no migration), so an in-memory copy can be
dropped on every write without the writers knowing about it. Its listener runs before the write
commits and also when it rolls back: only drop cached values there, fill a copy only from a read
outside a transaction, and keep it per database object (a `WeakMap` keyed by the `Db`). Used by
the cached settings row (`src/features/settings/AGENTS.md`) and the chat reward cooldowns.

A migration generated on a branch must stay the newest one in `drizzle/meta/_journal.json` when it
merges: the migrator applies only entries whose `when` is newer than the last one it ran, so an
older one merged after a newer one is silently skipped (`test/repo-invariants.test.ts` checks the
order). When `main` gained a migration since yours, rebase and run
`pnpm db:regenerate --name <change>`, also to solve a conflict in the journal during the rebase. It
deletes the migrations that are not on `origin/main`, generates one again on top, never touches
those on `origin/main`, and prints statements you had written by hand (a backfill) to add back.
On a branch stacked on another that has a migration of its own, add `--base <that branch>`, or its
migration is deleted too.

`test/db-migration-upgrade.test.ts` fills every table with rows and runs each new migration on them:
a new NOT NULL column without a default, or a unique index over values that repeat, fails there, as
it would at the deploy.

## Generating a rename

For a renamed column or table drizzle-kit asks whether it is new or renamed, and it can only ask in
a terminal. Without one, `pnpm db:generate` fails and writes nothing. In a shell without a terminal,
`script` (util-linux) lends it one. The first choice is "create", so press Down, then Enter:

```sh
(sleep 5; printf '\033[B'; sleep 1; printf '\r'; sleep 3) |
  script -qec 'pnpm db:generate --name rename-note' /dev/null
```

Then read the new file in `drizzle/`: it must say `RENAME COLUMN` or `RENAME TO`. A `DROP` beside an
`ADD` loses the data: run `git restore drizzle`, delete the new files there and try again. Each
further rename in the same change asks again (another Down and Enter), so generate one at a time.
