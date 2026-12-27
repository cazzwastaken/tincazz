# Tickets

Support tickets: staff post panels (`/tickets`), members open a ticket from a panel's button or
menu (optionally after an intake form), and the ticket is a private thread of the panel's channel
or a private channel. Staff act in it with `/ticket` or its first message's buttons.

## Files

| File                        | Role                                                                             |
| --------------------------- | -------------------------------------------------------------------------------- |
| `config.ts`                 | Limits, text bounds, timings and the permission sets each place needs            |
| `custom-ids.ts`             | `tk:*` IDs; each names its server, checked against the interaction's             |
| `store.ts`                  | Panels, ticket types (categories), staff roles, questions, tickets, settings     |
| `checks.ts`                 | Channel, parent and transcript validators, `ticketPermissionProblems`            |
| `cards.ts`                  | Panel, header, closed, transcript and DM cards; the form and close modals        |
| `panel.ts`                  | `ticketPanels`, a `syncedCards` sync: edited on change, re-posted when deleted   |
| `open.ts`                   | `openTicket`: reserve within limit and cooldown, make the place, post, mark open |
| `resume-open.ts`            | `resumeOpens`, `finishResumedOpens`: opens left `opening` (startup, hourly)      |
| `gone.ts`                   | `closeGoneTickets` (asks Discord, never the cache), `deletePlace`                |
| `header.ts`                 | `findTicketPlace`, `ticketPlace`, `refreshTicketHeader` (the first message)      |
| `transcript.ts`             | `collectTranscript`, `transcriptHeader`, `transcriptEntry`, `discordRefused`     |
| `close.ts`                  | `closeTicket`: first close wins, transcript, DM, then lock/archive or delete     |
| `actions.ts`                | Claim, unclaim, add, remove, rename; `ticketActor` and `ticketActionRefusal`     |
| `activity.ts`               | Open ticket channels in memory; `noteTicketActivity` (at most once a minute)     |
| `interactions.ts`           | What the panel, form and control handlers do                                     |
| `setup.ts`, `*-settings.ts` | The `/tickets` subcommands; `quickStartTickets` (also the `/setup` card's)       |
| `command-kit.ts`            | Shared by those subcommands: `ticketChangeRefusal`, `logTicketChange`, replies   |
| `autocomplete.ts`           | The `panel` and `category` option choices                                        |
| `log-text.ts`               | `TicketConfigChange` and its log card text (`ticketChangeText`)                  |
| `lifecycle.ts`              | Channel, thread, role and member cleanup; `startTickets` at ready                |
| `job.ts`                    | `ticket-autoclose`, hourly: old answers, unfinished opens/closes, quiet tickets  |

## Rules

- Staff of a ticket: one of its type's staff roles, or Manage Server, read from the interaction
  (Discord sends the member's current roles with it), never a cached member.
- Refusals are private; what staff do in a ticket (claim, add, rename...) is said there publicly.
- A member anti-nuke quarantined has no staff powers in a ticket (`ticketActor` reads it,
  `ticketActionRefusal` refuses with the shared wording), on `/ticket`, the buttons and the close
  form alike. Opening a ticket and closing one's own are not staff powers and stay allowed.
- `/tickets panel delete` and `category remove` only act from the Confirm button of their prompt
  (`ui/confirm.ts`), which checks Manage Server and the quarantine again (`ticketChangeRefusal`).
  `question remove` and `category role-remove` act at once: one command puts either back.
- A thread ticket adds its opener and up to `maxThreadStaff` cached staff role members by hand: a
  role mention only notifies or adds anyone when the bot may mention that role, and the bot does
  not ask for Mention Everyone. Pings use `allowedMentions.roles` only when `pingStaff` is on.
- Every open reserves its number first (`reserveTicket`, keyed by the interaction ID so a retry
  finds it) and releases it when Discord refuses, but only once its thread or channel is gone: a
  number is never reused while a place with its controls may exist (`abandonOpen` keeps the row).
- `headerMessageId` is stored as soon as the first message is sent. An `opening` row that has it is
  completed at startup; one without it has its place deleted, then its row.
- The controls and the close form only work in the ticket's own `channelId` (`controlRefusal`).
- Discord is asked about deleted tickets only for a member at their limit, and only after the reply
  is deferred: `openRefusal` must stay instant, since a form has to be shown within 3 seconds.
- A new ticket type's ID is above every ID its server's tickets still have (`addTicketCategory`).
- Auto-close passes `quietSince`, checked in the same update that begins the close.
- A member opens one ticket per server every `openCooldownMs`, taken from their newest row's
  `createdAt` (any status), so ticket rows of members still there must not be deleted early. The
  limit is checked first; a retried interaction finds its ticket before either.
- `answersKeptMs` after closing, the job empties a `closed` ticket's `answers`. Only `closed`: the
  header and transcript of an unfinished close still need them. Nothing may re-render a closed
  ticket from its row.
- A close is `open` to `closing` (compare-and-set, `beginTicketClose`: who, why, when), then the
  transcript, DM and lock or delete, then `closed`. `resumeTicketCloses` (startup, hourly job)
  finishes what is left, one run per ticket in the process. For the steps that must happen
  (reading and posting the transcript, the lock, the delete) only Discord refusing
  (`discordRefused`) lets one be given up; anything else leaves the ticket `closing`. The opener
  DM (`tellOpener`, given up after `dmTimeoutMs`) and the closing note in the ticket are best
  effort: any failure is skipped. Only Unknown Channel or Missing Access mean the place is gone
  (`findTicketPlace`).
- Close steps are at least once: what was posted or sent is remembered in memory only, so a restart
  mid-close can repeat the transcript, the DM or the closing note.
- A retried channel delete first saves what is newer than the delivered transcript
  (`saveNewer`); a thread is retired whatever its lock state, since staff may lock one by hand.
- `closing` counts as closed everywhere else: no controls, no activity, not against the member's
  limit, and a deleted channel leaves its row for the close to finish.
- Transcripts go only to a channel still hidden from `@everyone`; a channel ticket whose transcript
  could not be posted is kept, not deleted.
- An archived thread takes no edits (a quiet ticket archives itself after a week): `closeTicket`
  unarchives a thread before it shows the close on its first message.
- A deleted thread or channel closes its ticket with no transcript (`ticketChannelDeleted`).
  Deleting a channel deletes its threads without a thread delete event for each, so after a channel
  delete the server's open thread tickets whose thread is no longer cached are checked with Discord,
  and those it no longer has close (`ticketThreadParentDeleted`), wherever their panel is now.
- Text from staff or members is stored with `plainText` and shown with `staffText`.
- Config changes log `tickets_changed` through `logConfig`, after the write; opens and closes do
  not log.
