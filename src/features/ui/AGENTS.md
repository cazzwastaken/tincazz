# ui: shared Components V2 card helpers

`card-sync.ts` keeps a card posted (edit, re-post on delete or purge, startup check): `syncedCard`
for one per guild (the honeypot card and the join gate panel), `syncedCards` for several per guild
under their own keys (ticket panels and role panels, `<guildId>:<panelId>`). A new card the bot keeps posted goes
through one of them rather than a copy of its edit and re-post logic.

`confirm.ts` is the Confirm/Cancel prompt of a destructive staff command (`cf:<y|n>:<kind>:<token>`,
handled by `interaction-handlers/confirm-buttons.ts`): `/role add-all` and `remove-all`,
`/giveaway cancel`, `/tickets panel delete`, `/tickets category remove`, `/raid ban` and
`/rolepanels panel delete`. The command holds its
request under its interaction ID for 2 minutes (`holdConfirm`, in memory) and answers privately
with `confirmPrompt`; only the same member can press, once, and the feature's `ConfirmAction.run`
repeats every permission and quarantine check before it acts. A new prompt adds a name to
`confirmKinds`, an action to the handler's list and a line to the prompt saying what is lost; ask
only where one command can't put back what is destroyed. `/purge` predates it and keeps its own
copy (`moderation/purge-requests.ts`), which also leaves its own messages out of the purge.

`names.ts` makes names safe to show: `cleanDisplayName` and `markdownName` (no link, invite embed,
mention markup or formatting in the bot's voice; details in `src/features/social/AGENTS.md`), with
`NameOptions` for a longer limit or another fallback than a social name's. Every user or server
name the bot puts into its own text goes through `markdownName`, not `escapeMarkdown` or
`staffText` alone, which leave bare links and invites working. Both escape `<` with a backslash
rather than replacing it, so `<3` reads as typed; `test/markdown-escape.test.ts` checks every
`<...>` token form against a model of Discord's escape rule (`test/support/markdown.ts`).

A server name in a DM uses `serverName`: Discord's 100 characters and `the server` for a name with
nothing visible. That is every DM naming a server: to a member (honeypot, join gate kick,
moderation notices, appeal decisions, a closed ticket, a giveaway win, the daily streak reminder)
and to its owner or admins (anti-nuke alerts, log tamper alerts, the setup welcome). Role names in
those DMs (the anti-nuke owner alerts) go through `markdownName` too.
`test/dm-server-names.test.ts` runs each of those DM builders against link, invite, mention and
markdown names, and a new one joins its `builders` list. Two are not in that list: the daily streak
reminder (`economy/daily-reminder.ts`, built inside `setDailyReminder`, which saves a reminder
row) and the log tamper summary (`summaryCard`, private to `moderation/log-tamper.ts`).
