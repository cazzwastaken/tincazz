# reminders: personal reminders and their delivery timer

`config.ts` has the limits (`reminderLimits`, each value with its reason in a comment) and the
duration rules for the delay and the repeat interval. `store.ts` is the `reminders` table,
`access.ts` decides who stops a channel post (`channelBlocker`, used at creation and at delivery),
`inputs.ts` reads what `/remind` and `?remind` are given (`parseRemindPrefix`, `chooseTarget`,
`messageLink`, the replies in `remindMessages`), `create.ts` the one create path of every way of
setting a reminder (`saveReminder`: cap, mod log, card) and the channel check at creation
(`channelProblem`), `custom-ids.ts` the button and "Remind me" modal IDs, `cards.ts` the created,
list and delivered cards, `deliver.ts` one fire, `timer.ts` the delivery timer (started in
`ready.ts` right after the timed ban timer) and `job.ts` the daily `reminders-prune` job.

## Lifecycle

- `createReminder` inserts a `pending` row, counting the user's pending rows in the same
  transaction (`maxPendingPerUser`), and re-arms the timer. It throws on a target that does not
  match `guild_id`/`channel_id` or empty text without a `source_url`; the commands check the
  delay, interval and text bounds.
- A fire: one-off becomes `delivered`, recurring stays `pending` with `due_at` moved to the next
  occurrence after now (missed ones are skipped, never sent in a burst). A terminal failure, or a
  recurring channel reminder that had to come by DM, makes it `failed` (the recurring one stops).
  A transient failure puts it back to `pending` at its original `due_at` with a doubling backoff.
  After `maxTries` (about 15 minutes of failures) a one-off becomes `failed`; a recurring one skips
  that occurrence and stays `pending` at its next one with its tries reset, so an outage never
  stops it.
- Cancel deletes a pending or delivered row; the daily job deletes delivered and failed rows older
  than `keepDeliveredMs`. Row IDs are `AUTOINCREMENT`, never reused, so an old button or ID cannot
  reach a new row.
- Anything that changes when a row is next due calls `rearmReminders()`.

## Rules

- **Claim before send.** The timer claims a row with a conditional update (`claimReminder`) and
  only then sends, so a crash mid-send loses at most one fire and never repeats it. Only a
  transient failure reverts the claim; bookkeeping after a send stays outside the retry path.
- Every send has an enforced nonce made of the row, the fire's `dueAt` and whether it is the DM
  fallback (`fireNonce`), so a retry of a send that did arrive is not posted twice.
- **`guild_id` only on channel reminders.** A DM reminder stores no server, so it outlives the
  server it was set in and a server without the bot is never written. `purgeGuild` therefore
  deletes only that server's channel reminders.
- **A channel post pings the owner only** (`allowedMentions: { users: [owner] }`); a DM keeps the
  client's mention default. The text is shown as is. A server that is unavailable is retried like
  any transient failure. A channel that is gone, a bot or owner that cannot post, a timed-out or
  departed owner, or a terminal send error sends that fire by DM with a line saying why.
- **Retry and fail writes match the claimed row** (`retryReminder`, `failReminder`), so a cancel or
  snooze made while a send was in flight is never overwritten.
- **"Remind me" stores only a link.** The menu never reads the target message's content. The modal
  ID carries the channel and message; the handler ignores it unless the channel is the one the
  modal is submitted in, and builds the link, the target and the channel checks from the
  interaction. The menu has no `where`, so a channel the bot or owner cannot post in sends the
  reminder by DM (not logged) with a line saying why, instead of refusing.
- **Reminder text never reaches the process logger.** Warnings carry the row ID and the Discord
  error code and status only, never the text, the row or the error object.
