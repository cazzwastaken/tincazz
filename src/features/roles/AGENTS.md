# roles: always-roles, role checks and /role

Always-role store and role permission checks, enforcement for humans who passed screening,
restore limit, per-server bulk runner and hourly repair job. `commands.ts` handles `/role` and
`/settings alwaysrole`. Staff need Manage Roles to use `/role` and both Manage Roles and Manage
Server to add an always-role.

**Manage Roles** is required for gamba jackpot roles (`?gamba`, `/gamba` and the Spin again/Double
buttons), `/settings autorole`, always-role assignment, the join gate's Verify button, `/role`,
`/lock` and `/unlock`, giveaway winner roles (best effort, never blocking a draw) and anti-nuke's
quarantine. The bot's highest role must sit above every role it assigns or removes. The join gate
role can never be an auto-role, always-role or the jackpot role (`src/features/gate/AGENTS.md`).

An anti-nuke quarantined caller is refused by `/role`, and a staff bulk run stops once its starter
is quarantined (`stopReason`); always-role runs have no actor and are not affected.

The hourly job (`job.ts`) lists members over REST a page at a time (`guild.members.list` with
`cache: false`, pages one after another), never `guild.members.fetch()`: that keeps the whole
roster in memory until the next restart. It reads the server's always-roles once per page and calls
`enforceAlwaysRoles` only for an eligible member missing one, so a member who holds them all costs
no query.
