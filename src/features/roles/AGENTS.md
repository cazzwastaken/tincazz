# roles: always-roles, role checks and /role

Always-role store and role permission checks, enforcement for humans who passed screening,
restore limit, per-server bulk runner and hourly repair job. `commands.ts` handles `/role` and
`/settings alwaysrole`. Staff need Manage Roles to use `/role` and both Manage Roles and Manage
Server to add an always-role.

**Manage Roles** is required for gamba jackpot roles (`?gamba`, `/gamba` and the Spin again/Double
buttons), `/settings autorole`, always-role assignment, the join gate's Verify button, role panels, `/role`,
`/lock` and `/unlock`, giveaway winner roles (best effort, never blocking a draw) and anti-nuke's
quarantine. The bot's highest role must sit above every role it assigns or removes. The join gate
role can never be an auto-role, always-role or the jackpot role (`src/features/gate/AGENTS.md`), and
neither can a role on a role panel (`src/features/role-panels/AGENTS.md`).

A staff bulk run stops once its starter is anti-nuke quarantined (`stopReason`); always-role runs
have no actor and are not affected. What quarantine refuses: `src/features/antinuke/AGENTS.md`.

The hourly job (`job.ts`) lists members over REST a page at a time (`guild.members.list` with
`cache: false`, pages one after another), never `guild.members.fetch()`: that keeps the whole
roster in memory until the next restart. It reads the server's always-roles once per page and calls
`enforceAlwaysRoles` only for an eligible member missing one, so a member who holds them all costs
no query.

`/role add-all` and `remove-all` only start from the Confirm button of their prompt
(`roleRunConfirm`, `ui/confirm.ts`), which repeats every check of the command (`roleRunProblem`).
The prompt's number is the server's member count, said as the most that can change: an exact
count would need the member list the run itself fetches.

A bulk run lives in memory (`bulk.ts`), with no table. Each is `track`ed, and the shutdown calls
`stopRoleRuns`: every run, going or queued, stops before its next change (or while still waiting
for the member list) and logs `role_run_finished` with its counts and `stoppedByRestart`, inside
the drain window. Nothing resumes it: a staff run is run again (members already changed are
skipped, so that is safe) and the hourly `always-roles` job finishes a retro run. Keep a run's
loop free of long awaits that do not check `stopReason`, or the drain cuts it off unlogged.
