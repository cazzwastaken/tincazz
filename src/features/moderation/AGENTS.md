# moderation: cases, member and channel actions, mod log signals

Numbered cases (`cases.ts`), member and channel actions with their authority and hierarchy checks
(the member commands are split into `member-parse.ts` for options, `member-actions.ts`, one table
entry per action, `member-write.ts` for the case and its outcome, `member-notify.ts` for DMs (on by
default, with the reason; notes never DM), `case-views.ts` for `case` and `history`, `settings-command.ts`
for `/settings moderation dm`), channel lock state, the purge prompt (`purge-requests.ts`: held in
memory for 2 minutes, confirmed by the same moderator, permissions checked again, one bulk delete
keyed on the command's interaction ID; `until` only bounds that one page of 100, and its message
must exist in the channel before the prompt), `custom-ids.ts` (`mp:*` purge buttons, `mh:*` history
pages, stateless and re-authorized on each press), the no-retry REST wrapper for case writes
(`rest.ts`), the shared Discord error classifier (`discord-errors.ts`), startup recovery of cases
left pending by a restart (`recovery.ts`, run first in `ready.ts`).

Timed bans: `temp-bans.ts` (the `moderation_temp_bans` store and forgetting a ban changed by
someone else) and `temp-ban-timer.ts` (its own timer, started after recovery, that lifts due bans
through an `expire:<ban case>` unban case).

Warning escalation: `escalation-rules.ts` (the rules store, parsing and skip reasons),
`escalation-command.ts` (`/settings escalation`) and `escalation.ts` (applies a rule right after
a warning, under the same guard, through `writeCheckedMember`, the write path of the member
commands, as an `escalate:<warning interaction>` case).

The per-user guard shared by staff actions, the timer and escalation is in `member-locks.ts`.
Mod log signals: message edits and deletes, the audience guard, the rate budget (AutoMod cards are
admitted at once and sent after collecting) and Discord audit log and AutoMod events.

Corrected reasons: `case-edits.ts` (the append-only `moderation_case_edits` store) and
`case-edit-command.ts` (`/edit-case`: who may edit which case). `join-log.ts` is the join and leave
log (`/settings logs joins`), called by the member listeners and the audit log handler.

`/settings import dyno` previews or stores supported legacy Dyno cases as history only. Imported
cases follow current read access to the original channel and never count as active warnings or
participate in appeals.

## Where to change things

Reserve the case before any Discord write, never replay an uncertain one. Touch
`src/features/moderation/`, the top-level moderation commands and their `?` equivalents (see
`src/commands/admin/AGENTS.md`), `test/moderation-*.test.ts` and `docs/moderation.md`.

## Discord notes

- Anyone can send a prefix command, so it refuses from the cached member before any request to
  Discord (`memberPrefixRefusal`, `cachedChannelProblem`); whoever passes still gets the fresh
  check. A new prefix flag names the actions that take it (`prefix-args.ts`): others refuse it.
- Checks the staff member's permission and role hierarchy separately from the bot's (permissions
  table in `docs/moderation.md`). Each moderation command defaults to its own staff permission for
  visibility only; the runtime checks stay.
- Message edit and delete logs are off until `/settings logs messages` turns them on, and must
  never widen who can read the source (`message-audience.ts` reuses the Hall of Fame guard:
  `audienceGaps` with `channelAccess`, the source needing View Channel and Read Message History,
  the mod log channel View Channel; `test/moderation-audience.test.ts` checks it against
  discord.js' permission math).
- Audit log events need View Audit Log; AutoMod events need Manage Server.
- Text shown in Markdown goes through `staffText` (staff-written) or `literalText` (both in
  `staff-text.ts`; a deleted message's excerpt), never bare `escapeMarkdown`: after `<:` or `<a:`
  it leaves every later `_` live, and one of a run of four `_` or `*`. Names use `markdownName`.
- The punishment DM (`member-notify.ts`) and the log tamper DMs (`log-tamper-cards.ts`) name the
  server as `src/features/ui/AGENTS.md` says; reasons go through `staffText`. The deleted text
  in a log tamper DM is anyone's words (any member who can post in a log channel), so it goes in a code block (`excerpt`: a zero-width
  space after every backtick, so it cannot close the fence) and is cut to the room the card
  leaves, never the card itself: the closing fence and the real channel link always survive.
- Log tamper alerts: `log-tamper.ts` (the delete handlers and bursts), `log-tamper-ports.ts`
  (limits, the Discord access a test replaces, the admin roster), `log-tamper-deleter.ts` (who
  deleted it, from the audit log) and `log-tamper-cards.ts` (the DM cards). The container fields
  are declared in the file that uses them.
- Log tamper alerts are throttled per server (`log-tamper.ts`): the first is sent at once, then
  every deletion is counted synchronously (before any await) into a summary per
  `burstWindowMs`. Held deletions do no per-message audit lookup (one read per summary) and are
  never settled in `recordDelete`. Keep pending state to counts and a few short samples, and the
  timer unref'd. Overlapping roster lookups share one fetch; a failed one is not cached. The
  roster is read in REST pages with `cache: false` (never a gateway fetch of every member, which
  stays in memory), keeping only the human administrators and their role IDs.
- Requests carrying a case audit reason are never retried (`rest.ts`).
- A mass ban (`src/features/raid/`) reserves one case per user as `raid:<command interaction>:<user>`
  (`massBanInteractionId`) and reuses this folder's checks, guards, dispatch check and settling. A
  rule added to `/ban` belongs there too (`massBanTargetProblem`).
- Automatic actions (timed ban expiry `expire:<ban case>`, warning escalation
  `escalate:<warning interaction>`, join gate kicks `gate:<user>:<joined at>`) use deterministic
  interaction IDs so the case table's unique index stops a second run, check permissions as staff
  would, and take the same per-user guard as the slash forms (`member-locks.ts`). They name the
  bot as the actor and leave a refused or unconfirmed write to staff instead of retrying it. A
  warning escalation follows a staff action, so it names that moderator instead, runs under the
  same guard right after the warning, applies only if the moderator and the bot both pass the
  escalated action's own checks, and goes through `writeCheckedMember`, never a copy of it.
- `moderation_cases.reason` never changes after the case is reserved: Discord's ban reason is built
  from it (`auditReason`), and appeals, timed bans and recovery compare the two. A correction is a
  row in `moderation_case_edits`; read it (`correctedReasons`, `caseEdits`) only to show it to staff,
  and never spread it into a `ModerationCase`.
- A leave is held for a few seconds (`joinLogLimits.leaveHoldMs`), then dropped when a card already
  explains it (`removalLogged`). A new way for the bot to remove a member needs a kick or ban case, or
  a check there. The leave log never fetches the audit log, and must not delay the listeners.
- Anything that makes the bot delete a user's message calls `markOwnDelete` first, and any ban the
  bot sends with `deleteMessageSeconds` above 0 calls `markOwnBanPurge(guildId, userId)` first
  (`own-deletes.ts`). Both the single and the bulk delete log handlers skip marked messages.
- A destructive staff action asks for a button press first (see the purge prompt); the case stays
  keyed on the command's interaction ID, so a repeated press finds it and never writes again.
- The timed ban timer is not the hourly scheduler: it sleeps until the next expiry (at most an
  hour) and every change to `moderation_temp_bans` re-arms it (`rearmTempBans`). It never replays
  a refused or unconfirmed unban; it leaves those to staff through the mod log.
  `test/moderation-temp-bans.test.ts` covers it with fake timers.
- Timed bans: a refused ban read (no Ban Members) is not retried every 5 minutes: the timer asks
  nothing while the permission is missing, retries hourly and posts one `temp_ban_blocked` card
  per episode (`blocked_at`). A ban Tincazz took over (`adopted`) needs an exact reason match and
  a complete audit read showing no newer ban; without one, Tincazz keeps the ban with a
  `temp_ban_kept` (`why: 'unverifiable'`) card, even when the reason matches. An older row with
  unknown provenance (`legacy`) can never be verified, so it is never lifted automatically: the
  ban is kept, with a `temp_ban_kept` card. For bans Tincazz sent, raw audit entries are ordered against the Discord write, not the case reservation before
  the DM. A failing row never delays the others.
- Message evidence is opt-in and must not widen access to its source: bind the checked
  destination and recheck it before REST dispatch.
