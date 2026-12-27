# appeals: ban appeals

The appeals channel is a `guild_settings` column, and there is one appeal per ban case
(`moderation_appeals`: claimed before its card is posted, the first decision wins). `ap:*` custom
IDs. Who may appeal which ban: the target, of an applied or unconfirmed ban no later unban lifted.
The Appeal button every ban DM carries while appeals are on, the DM side (`submit.ts`), Accept (an
unban case under `appeal:<ban case>`) and Deny (`decide.ts`), and the `/settings appeals` handlers
(`settings-command.ts`, kept out of `commands/`; `applyAppealsChannel` is the shared core, with the
optional ping role, which must be mentionable since the bot has no Mention Everyone).

Pressing Appeal again answers from the database: a closed appeal's outcome (`appealStatusText`),
or for an open one a check that posts its card again when it went missing (`appealPress`, then
`submitAppeal` with no text). The user's text is shown in a code block (`codeBlock` in `cards.ts`:
a zero-width space after each backtick keeps it inside). A ban lifted another way (an applied unban
case in `member-write.ts`, a timed ban ending in `temp-ban-timer.ts`, `guildBanRemove` in
`listeners/appeal-ban-remove.ts`, or found lifted by Deny) closes its open appeals through
`lifted.ts`: saved as `accepted` with no `decidedBy` (`isLiftedAppeal`), the card refreshed
(`refreshAppealCard`, `card-history.ts`), nobody told. Problems staff must fix go to the config log
once per server and kind (`alerts.ts`) until an appeal goes through or the setting changes. The
card's History button (`history.ts`, `appeal-history.ts`) is a server handler; `/case` shows an
appeal's status through `appealCaseLines`.

The card shows a ban reason staff corrected (`correctedReason` in `AppealCardExtras`) and
`/edit-case` refreshes it. That is display only: `matchesAppealedBan` compares Discord's ban with the
case's own reason, so never pass it a corrected one, and never show the user a correction.

## Where to change things

`config.ts` (text limits), `checks.ts` (who may appeal which ban, the channel rule; the user's text is cut and cleaned by
`plainText` in `moderation/staff-text.ts`),
`store.ts`, `cards.ts`, `submit.ts` (the DM side), `decide.ts` (Accept and Deny), `lifted.ts`
(closing on a lifted ban), `alerts.ts`, `history.ts`, `settings-command.ts` for `/settings appeals`; the DM
handlers are in `dmHandlers`; then `test/appeals-*.test.ts`, the
`/help` page, `docs/moderation.md#ban-appeals`.

## Discord notes

The Appeal button and its form are used from a DM, so their handlers are listed in `dmHandlers`
(see `src/features/install/AGENTS.md`). Imported Dyno cases never participate in appeals.
The decision DM names the server as `src/features/ui/AGENTS.md` says, and shows the user's and
staff's text through `staffText`.
