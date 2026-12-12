# roles: always-roles, role checks and /role

Always-role store and role permission checks, enforcement for humans who passed screening,
restore limit, per-server bulk runner and hourly repair job. `commands.ts` handles `/role` and
`/settings alwaysrole`. Staff need Manage Roles to use `/role` and both Manage Roles and Manage
Server to add an always-role. The Manage Roles and role-conflict rules are in the root "Discord
and Sapphire notes".

An anti-nuke quarantined caller is refused by `/role`, and a staff bulk run stops once its starter
is quarantined (`stopReason`); always-role runs have no actor and are not affected.
