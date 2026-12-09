# db: SQLite schema and openDatabase

The Drizzle schema (`schema.ts`) and `openDatabase`, exposed as `container.db`. `backup.ts` has
the `VACUUM INTO` snapshots (`pre-migrate-*` before a migration, which refuses to start when it
cannot be written, `daily-*` from the scheduler) and their pruning. Rules for changing the schema
are in the root "Database".
