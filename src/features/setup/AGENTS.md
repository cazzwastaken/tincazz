# setup: the private /setup card

`su:1:*` controls bind drafts to the original command and its caller, and each press rechecks
Manage Server. Both setup and `/settings` use `settings/log-settings.ts` to apply log destinations
and message logging. Optional pages read the same settings view and mostly hand off to existing
commands (including restricted `/antinuke`); opening and navigation never write. Two buttons do
write from the card, both in `apply.ts`: `createSetupTicketPanel` (`tkCreate`, the panel
`/tickets setup` posts) and `applySetupAppeals` (`apApply`, what `/settings appeals set` changes).
Each rechecks Manage Server and runs the same checks and log line as its command.

- `preflight.ts`: the bot's missing server-level permissions, from `botPermissions`
  (`features/install/permissions.ts`) and grouped by the features they block, plus the role
  position hint. The first page shows them and the finish page lists them; both work them out
  again on every render from the cached bot member (`guild.members.me`), never from a stored
  result.
- `groupDetails` describes every feature line of the optional pages' `settingsSections`. A line
  without one still shows with its command; `test/setup-cards.test.ts` fails until it has one.
- The finish page summarises what is on, the bot permissions missing, the sections' `problems`
  (the first few) and the features not set up yet, with no controls.
- `welcome.ts`: one card for a server the bot joins while running, a few seconds later (Discord
  gives the bot its role just after it joins). It goes to the system channel when the bot has View
  Channel and Send Messages there, otherwise by DM to the owner (naming the server with
  `serverName`), with `allowedMentions: { parse: [] }`. `guild-return.ts` schedules it only for a
  server not marked as departed, so one added back within the grace period is not welcomed again.
