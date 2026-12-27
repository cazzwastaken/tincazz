# listeners: Discord and Sapphire event listeners

Auto-loaded. One file per listener, or per group of listeners that share helpers and a purpose
(`command-denied.ts`, `interaction-errors.ts`, `unanswered-components.ts`, `gateway-events.ts`);
every exported class is a piece and names itself in its constructor. Current groups:

- Moderation signals (`mod-*.ts`; `mod-temp-ban-events.ts` reads raw audit log events to forget
  timed bans changed by hand). `appeal-ban-remove.ts` closes the open ban appeals of a user unbanned
  in Discord.
- Member join, leave, screening and always-role restoration (the member join listener runs the
  gate's age kick first, then the join log; the leave listener hands every leave, bots and uncached
  members included, to `features/moderation/join-log.ts` first, which returns at once when it is off).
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
- The role panel re-post (`role-panel-delete.ts`, `role-panel-bulk-delete.ts`).
- Ready, server departure and return (`guild-leave.ts`, `guild-return.ts`). `guild-return.ts`
  also schedules the setup welcome (`features/setup/welcome.ts`) for a server joined while
  running (`guildCreate`, never `guildAvailable`) that was not marked as departed.
- Errors (`interaction-errors.ts`): a generic reply when a slash command, context menu, handler
  `run` or prefix command throws (ephemeral, or a public card for a prefix command). Sapphire's
  core listeners log the first three; the prefix one is named `CoreMessageCommandError`, which
  replaces Sapphire's piece, and logs one line with the command, server, channel and message ID.
  Log the error object or, for a `UserError`, its identifier (`logPieceError`): never the message
  text or what the user typed.
- Denials (`command-denied.ts`): the reply when a precondition refuses a command. Sapphire's
  built-in denials are reworded by identifier (`denialText`: cooldown as "On cooldown: try again
  <time>", `runIn`, and the rest); a precondition of ours keeps its own message, and
  `context.silent` sends nothing. A prefix command on cooldown is answered once per user and
  command for that cooldown (`claimCooldownNotice`, a bounded map), since its card is public.
- Unanswered components (`unanswered-components.ts`): a button, select or modal that no handler
  decoded (an old custom ID, a removed feature) gets an ephemeral "from an older version" reply
  after `unansweredAfterMs` (2 s, under Discord's 3 s), or the generic error when a handler's
  `parse` threw (logged once by the piece named `CoreInteractionHandlerParseError`). An
  interaction a handler decoded (`InteractionHandlerParseSome`) or that was answered or deferred
  is never touched, so a handler must acknowledge within 3 s itself.
- Gateway (`gateway-events.ts`): one log line per shard disconnect, reconnect, resume, ready and
  error. The restart after a long outage is `features/health/watchdog.ts`, started in
  `src/index.ts`.
- Giveaways: a deleted post ends its unfinished giveaway, from raw single and bulk delete events
  (`giveaway-events.ts`), and a member who leaves loses their entries in the server's open
  giveaways, whose cards recount (`giveaway-member-leave.ts`). Ready starts the giveaway runner
  and registers the `giveaway-prune` job; `role-delete.ts` clears a deleted role from the giveaway
  settings. See `src/features/giveaways/AGENTS.md`.
- Role shop: Ready starts its timer (`startShopRoleTimer`) synchronously, before any press, and
  `member-leave.ts` ends what the member had bought. See `src/features/shop/AGENTS.md`.
- AI chat (`ai-chat.ts`): a thin listener that hands a direct @-mention to
  `features/ai-chat`; it returns at once when no API key is set. `ai-chat-question-delete.ts` and
  `ai-chat-question-bulk-delete.ts` delete the answer (and turn) of a deleted question, with or
  without a key; `ai-chat-question-edit.ts` answers an edited question again, fetching nothing
  unless the message has a remembered answer.
- Hall of Fame reactions, edits and deletes from raw events (`halloffame-events.ts`).
