# commands/admin: staff and server-management commands

- Top-level staff moderation commands: `/warn`, `/note`, `/revoke-warning`, `/kick`, `/ban`,
  `/unban`, `/timeout`, `/untimeout`, `/case`, `/edit-case`, `/history`, `/purge`, `/slowmode`,
  `/lock` and `/unlock`. Each has a `?` prefix equivalent and private case/history replies. The "Mod history"
  user context menu mirrors `/history` (`?case` and `?history` DM their cards). Logic is in
  `src/features/moderation/` (see its AGENTS.md).
- `/raid` (`pause`, `resume`, `status`, `ban`): Manage Server, plus Ban Members for `ban`; slash
  only, since a pasted list doesn't belong in a channel. Logic in `src/features/raid/` (see its
  AGENTS.md).
- `/setup`: private guided setup for Manage Server: a quick page that turns on AI chat and logs in
  one press, then the bot's missing permissions, log
  destinations, message logging, then optional settings and the commands that configure them
  (ban appeals and a ticket panel can be applied in the card), and a finish summary.
- `/settings` (Manage Server): the server's command prefix (`prefix set|clear`, slash only so a
  bad prefix can't lock staff out), config, mod and economy log channels, message logging, the join and leave log, moderation
  DMs, warning escalation rules, ban appeals (`appeals set|clear`), join auto-roles, always-roles,
  the gamba jackpot role, game channels, AI chat (`aichat set|add|remove|context|serverinfo|prompt|bypass`), the honeypot (`honeypot set|clear|rename|rotate`), the join gate
  (`gate set|age|clear`, also Manage Roles), the Hall of Fame channel, threshold and allowed
  channels (`halloffame set|threshold|allow|disallow|clear`), and giveaways (`giveaways set|clear|block|unblock|blocked`: the manager role, the
  default ping role, winner DMs and the server's blocklist); `show` lists every setting and its
  problems, and `import dyno` brings in legacy Dyno moderation cases. `settings.ts` builds the
  options and maps each group and subcommand to its feature's handler in `handlers`; the handler
  signature and file names are in `src/features/settings/AGENTS.md`.
- `/role`: Manage Roles; add or remove roles for one member or in bulk.
- `/antinuke`: server owner or highest-role administrators, hidden behind Administrator.
  `?antinuke restore` only ends the sender's own quarantine.
- `/giveaway` (`giveaway.ts` builds the options and dispatches; logic in `features/giveaways/`
  `create.ts`, `manage.ts`, `autocomplete.ts`, see its AGENTS.md): `create`, `drop`, `end`,
  `cancel`, `reroll`, `edit`, `entrants`, `remove`, `info` and `list`. Every subcommand but `list`
  needs Manage Messages at the server level and View Channel plus Manage Messages in the
  giveaway's channel, or the server's giveaway manager role with View Channel and Send Messages
  there; a coin prize (and raising a coin giveaway's winners) also needs Manage Server, a winner
  role Manage Roles, and a non-mentionable `ping` role Mention Everyone in the channel. `list` is
  open to everyone, limited to channels they can read.
- `/tickets` (Manage Server, re-checked on a fetched member): `setup` (quick start, `quickStartTickets`), and the `panel`,
  `category`, `question` and `config` groups; `panel` and `category` autocomplete for Manage
  Server members only. Each subcommand is a function in `src/features/tickets/` (see its
  AGENTS.md), mapped by name in `runs`. Its member-facing companion `/ticket` is in
  `commands/general/`. Player and staff guide: `docs/tickets.md`.
- `/rolepanels` (Manage Server and Manage Roles, re-checked on a fetched member): the `panel` and
  `role` groups, each subcommand a function in `src/features/role-panels/commands.ts` mapped by
  name in `runs`. Staff guide: `docs/role-panels.md`.
- What an anti-nuke quarantined staff member is refused, in every command here, is listed once in
  `src/features/antinuke/AGENTS.md` (`quarantineRefusal`). A new staff entry point calls it too.
