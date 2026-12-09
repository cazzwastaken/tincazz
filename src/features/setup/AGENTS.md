# setup: the private /setup card

`su:1:*` controls bind drafts to the original command and its caller, and each press rechecks
Manage Server. Both setup and `/settings` use `settings/log-settings.ts` to apply log destinations
and message logging. Optional pages read the same settings view and hand off to existing commands
(including restricted `/antinuke`); opening and navigation never write.
