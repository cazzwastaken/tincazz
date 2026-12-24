# interaction-handlers: component and modal handlers

One file per handler, auto-loaded. Handlers: gamba, coinflip, dice and help buttons and menu, the
dice Change call menu, the daily card's Collect and Remind me
buttons (`economy-buttons.ts`, owner only), leaderboard paging and category select, the caption modal, the Hall of Fame
allow channel select (`hall-allow-select.ts`), the `/setup` controls, the `/settings show` section menu, the purge
Confirm/Cancel buttons, the Confirm/Cancel buttons of the other destructive staff commands
(`confirm-buttons.ts`, over `features/ui/confirm.ts`), the `/history` Older/Newer buttons, the message log's Get User ID button
(`message-log-user.ts`), the join gate Verify button, the ban
appeal button and form used from a DM (`appeal-open.ts`, `appeal-form.ts`, in `dmHandlers`) and
the appeal card's Accept and Deny buttons, Deny form and History button (`appeal-history.ts`),
the ticket panel's buttons and menu (`ticket-open.ts`, `ticket-menu.ts`), its intake form
(`ticket-form.ts`), a ticket's Claim, Unclaim and Close buttons (`ticket-controls.ts`) and close
reason form (`ticket-close-form.ts`), all thin over `features/tickets/interactions.ts`,
the giveaway card's Enter, Entrants and Details, the private Leave and entrant paging, and the
announcement's Claim (`giveaway-buttons.ts`, thin over `features/giveaways/interactions.ts`),
the AI chat prompt form
(`ai-chat-prompt-modal.ts`) and answer buttons (`ai-chat-answer-buttons.ts`), the quote Next and
Surprise me buttons (`quote-restyle.ts`: only the quote's maker; a server handler, since it fetches
the message again), and the reminder
Snooze and Stop buttons (`reminder-buttons.ts`) and "Remind me" form (`reminder-modal.ts`), both
in `utilityHandlers`, so they also work in DMs and servers without the bot. Server handlers extend
`ServerInteractionHandler` (see `src/features/install/AGENTS.md`).
