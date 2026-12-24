# guilds: data of departed servers

Marks (`departed_guilds`), the daily cleanup job (30 day grace; the job marks nothing while it can
see none of the servers with data, or when too many are missing at once, until that has lasted
`guardMs` (7 days), when the missing ones are marked as removed; asks Discord over REST
before purging), `guildTables` and `purgeGuild`. A table with a `guild_id` column must be added to
`guildTables` (`purge.ts`); `test/guild-cleanup.test.ts` checks it. After a purge the job calls
`compactDatabase` (`src/db/AGENTS.md`), so no copy of the rows stays in the database files.
