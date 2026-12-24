# listeners: Discord and Sapphire event listeners

One file per listener, auto-loaded. Current groups:

- Moderation signals (`mod-*.ts`; `mod-temp-ban-events.ts` reads raw audit log events to forget
  timed bans changed by hand). `appeal-ban-remove.ts` closes the open ban appeals of a user unbanned
  in Discord.
- Member join, leave, screening and always-role restoration (the member join listener runs the
  gate's age kick first).
- Channel and role delete cleanup: `channel-delete.ts` and `role-delete.ts` walk the registry in
  `features/settings/cleanup.ts` (see `src/features/settings/AGENTS.md`; add a cleanup there, not
  here). Chat rewards.
- Tickets: a member's message in an open ticket keeps it from auto-closing (`ticket-activity.ts`,
  one map lookup per message), the panel re-post after a single or bulk delete
  (`ticket-panel-delete.ts`, `ticket-panel-bulk-delete.ts`), and a deleted ticket thread closing
  its ticket from the raw event (`ticket-thread-delete.ts`, so an uncached thread counts). The
  member leave listener closes a leaver's open tickets, and ready starts tickets
  (`startTickets`: stale opens dropped, tickets of channels deleted offline closed, activity tracking rebuilt,
  panels checked).
- Anti-nuke: audit log entries counted and held-back roles watched (`antinuke-audit-log.ts`), and
  protection re-checked when the bot's own member or any role changes (`antinuke-member-update.ts`,
  `antinuke-role-update.ts`); see `src/features/antinuke/AGENTS.md`.
- The honeypot trigger and card re-post after a single or bulk delete (`honeypot.ts`,
  `honeypot-card-delete.ts`, `honeypot-card-bulk-delete.ts`).
- The join gate panel re-post (`gate-panel-delete.ts`, `gate-panel-bulk-delete.ts`).
- Ready, server departure and return (`guild-leave.ts`, `guild-return.ts`). `guild-return.ts`
  also schedules the setup welcome (`features/setup/welcome.ts`) for a server joined while
  running (`guildCreate`, never `guildAvailable`) that was not marked as departed.
- A generic ephemeral reply when a command or handler throws, and replies when a precondition
  denies a command, such as a cooldown.
- Giveaways: a deleted post ends its unfinished giveaway, from raw single and bulk delete events
  (`giveaway-events.ts`), and a member who leaves loses their entries in the server's open
  giveaways, whose cards recount (`giveaway-member-leave.ts`). Ready starts the giveaway runner
  and registers the `giveaway-prune` job; `role-delete.ts` clears a deleted role from the giveaway
  settings. See `src/features/giveaways/AGENTS.md`.
- AI chat (`ai-chat.ts`): a thin listener that hands a direct @-mention to
  `features/ai-chat`; it returns at once when no API key is set. `ai-chat-question-delete.ts` and
  `ai-chat-question-bulk-delete.ts` delete the answer (and turn) of a deleted question, with or
  without a key; `ai-chat-question-edit.ts` answers an edited question again, fetching nothing
  unless the message has a remembered answer.
- Hall of Fame reactions, edits and deletes from raw events (`halloffame-events.ts`).
