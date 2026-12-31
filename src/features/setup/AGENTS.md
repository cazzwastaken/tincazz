# setup: the private /setup card

`su:1:*` controls bind drafts to the original command and its caller, and each press rechecks
Manage Server. Both setup and `/settings` use `settings/log-settings.ts` to apply log destinations
and message logging. Optional pages read the same settings view and mostly hand off to existing
commands (including restricted `/antinuke`); opening and navigation never write. Besides the quick page's
**Turn on** (`quick.ts`), two buttons write from the card, both in `apply.ts`: `createSetupTicketPanel` (`tkCreate`, the panel
`/tickets setup` posts) and `applySetupAppeals` (`apApply`, what `/settings appeals set` changes).
Each rechecks Manage Server and runs the same checks and log line as its command.

- `preflight.ts`: the bot's missing server-level permissions, from `botPermissions`
  (`features/install/permissions.ts`) and grouped by the features they block, plus the role
  position hint. The logs page shows them and the finish page lists them; both work them out
  again on every render from the cached bot member (`guild.members.me`), never from a stored
  result.
- `groupDetails` describes every feature line of the optional pages' `settingsSections`. A line
  without one still shows with its command; `test/setup-cards.test.ts` fails until it has one.
- The finish page summarises what is on, the bot permissions missing, the sections' `problems`
  (the first few) and the features not set up yet, with no controls.
- `open.ts`: `openSetup`, the one way to a setup card, from `/setup` and the welcome's controls. The
  card is bound to that interaction, so the component handler accepts both origins.
- `quick.ts`: the first page. It only turns things on and lists only what is off (`offered`), so it
  cannot undo a configured server's choices. `settled` adds what a pick needs (a mod log for the
  join and deleted message logs, AI chat for its lookups). `applyQuickSetup` works the picks out
  again on a fresh member, runs the same writers and log lines as the commands, never moves a log
  that has a channel, limits AI chat to its channel before turning it on, and deletes a log channel
  it created when the logs could not be set. AI server lookups are never ticked for anyone. A new
  feature needs a `quickFeatures` entry at the end (its place is a bit in the custom ID, and five
  fill the one base 32 digit), its text, its `offered` check and its write.
- `welcome.ts`: one card for a server the bot joins while running, a few seconds later (Discord
  gives the bot its role just after it joins). It goes to the system channel when the bot has View
  Channel and Send Messages there, pinging only who added the bot (audit log), with the
  `wel:1:*` controls (`interaction-handlers/welcome-components.ts`). Otherwise it is a DM to the
  owner (naming the server with `serverName`) that pings nobody and has no controls.
  `guild-return.ts` schedules it only for a server not marked as departed, so one added back within
  the grace period is not welcomed again. Its banner is `assets/onboarding/welcome.png`, our own
  drawing in Noto Sans.
