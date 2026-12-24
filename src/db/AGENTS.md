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
older one merged after a newer one is silently skipped. When `main` gained a migration since yours,
delete yours and run `pnpm db:generate` again after rebasing. `test/repo-invariants.test.ts`
checks the order.
