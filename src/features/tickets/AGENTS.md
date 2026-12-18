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
| `panel.ts`                  | `ticketPanels`, a `syncedCards` sync: edited on change, re-posted when deleted   |
| `open.ts`                   | `openTicket`: reserve within the member's limit, make the place, post, mark open |
| `close.ts`                  | `closeTicket`: first close wins, transcript, DM, then lock/archive or delete     |
| `actions.ts`                | Claim, unclaim, add, remove, rename; `ticketActor` and `ticketActionRefusal`     |
| `interactions.ts`           | What the panel, form and control handlers do                                     |
| `setup.ts`, `*-settings.ts` | The `/tickets` subcommands; `quickStartTickets` (also for the setup slice)       |
| `lifecycle.ts`              | Channel, thread, role and member cleanup; `startTickets` at ready                |
| `job.ts`                    | `ticket-autoclose`, hourly                                                       |

## Rules

- Staff of a ticket: one of its type's staff roles, or Manage Server, read from the interaction
  (Discord sends the member's current roles with it), never a cached member.
- Refusals are private; what staff do in a ticket (claim, add, rename...) is said there publicly.
- A thread ticket adds its opener and up to `maxThreadStaff` cached staff role members by hand: a
  role mention only notifies or adds anyone when the bot may mention that role, and the bot does
  not ask for Mention Everyone. Pings use `allowedMentions.roles` only when `pingStaff` is on.
- Every open reserves its number first (`reserveTicket`, keyed by the interaction ID so a retry
  finds it) and releases it when Discord refuses; rows stuck in `opening` are dropped at startup.
- Closing is compare-and-set (`closeTicketRow`). Transcripts go only to a channel still hidden from
  `@everyone`; a channel ticket whose transcript could not be posted is kept, not deleted.
- Text from staff or members is stored with `plainText` and shown with `staffText`.
- Config changes log `tickets_changed` through `logConfig`, after the write; opens and closes do
  not log.
