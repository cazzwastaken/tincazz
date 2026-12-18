# commands/admin: staff and server-management commands

- Top-level staff moderation commands: `/warn`, `/note`, `/revoke-warning`, `/kick`, `/ban`,
  `/unban`, `/timeout`, `/untimeout`, `/case`, `/history`, `/purge`, `/slowmode`, `/lock` and
  `/unlock`. Each has a `?` prefix equivalent and private case/history replies. The "Mod history"
  user context menu mirrors `/history` (`?case` and `?history` DM their cards). Logic is in
  `src/features/moderation/` (see its AGENTS.md).
- `/setup`: private guided setup for Manage Server: log destinations, message logging, then
  optional settings and the commands that configure them.
- `/settings` (Manage Server): the server's command prefix (`prefix set|clear`, slash only so a
  bad prefix can't lock staff out), config, mod and economy log channels, message logging, moderation
  DMs, warning escalation rules, ban appeals (`appeals set|clear`), join auto-roles, always-roles,
  the gamba jackpot role, game channels, AI chat (`aichat set|add|remove|context|prompt|bypass`), the honeypot (`honeypot set|clear|rename|rotate`), the join gate
  (`gate set|age|clear`, also Manage Roles) and the Hall of Fame channel, threshold and exempt
  channels; `show` lists every setting and its problems, and `import dyno` brings in legacy Dyno
  moderation cases.
- `/role`: Manage Roles; add or remove roles for one member or in bulk.
- `/antinuke`: server owner or highest-role administrators, hidden behind Administrator.
  `?antinuke restore` only ends the sender's own quarantine.
- `/giveaway create` (server-level and channel Manage Messages) and `/giveaway cancel` (same staff
  checks), plus `/giveaway list`.
