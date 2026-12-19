# commands/admin: staff and server-management commands

- Top-level staff moderation commands: `/warn`, `/note`, `/revoke-warning`, `/kick`, `/ban`,
  `/unban`, `/timeout`, `/untimeout`, `/case`, `/history`, `/purge`, `/slowmode`, `/lock` and
  `/unlock`. Each has a `?` prefix equivalent and private case/history replies. The "Mod history"
  user context menu mirrors `/history` (`?case` and `?history` DM their cards). Logic is in
  `src/features/moderation/` (see its AGENTS.md).
- `/setup`: private guided setup for Manage Server: the bot's missing permissions, log
  destinations, message logging, then optional settings and the commands that configure them
  (ban appeals and a ticket panel can be applied in the card), and a finish summary.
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
- `/tickets` (Manage Server, re-checked on a fetched member; anti-nuke quarantine refuses all but
  `panel list` and `question list`): `setup` (quick start, `quickStartTickets`), and the `panel`,
  `category`, `question` and `config` groups; `panel` and `category` autocomplete for Manage
  Server members only. Each subcommand is a function in `src/features/tickets/` (see its
  AGENTS.md), mapped by name in `runs`. Its member-facing companion `/ticket` is in
  `commands/general/`. Player and staff guide: `docs/tickets.md`.
