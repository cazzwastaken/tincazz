# interaction-handlers: component and modal handlers

One file per handler, auto-loaded. Handlers: gamba, coinflip, dice and help buttons and menu, the
dice Change call menu, leaderboard paging and category select, the caption modal, the Hall of Fame
exempt channel select, the `/setup` controls, the `/settings show` section menu, the purge
Confirm/Cancel buttons, the `/history` Older/Newer buttons, the message log's Get User ID button
(`message-log-user.ts`), the join gate Verify button, the ban
appeal button and form used from a DM (`appeal-open.ts`, `appeal-form.ts`, in `dmHandlers`) and
the appeal card's Accept and Deny buttons and Deny form, and the AI chat prompt form
(`ai-chat-prompt-modal.ts`) and answer buttons (`ai-chat-answer-buttons.ts`), and the reminder Snooze and Stop buttons (`reminder-buttons.ts`,
in `utilityHandlers`, so it also works in DMs). Server handlers extend
`ServerInteractionHandler` (see the root "Discord and Sapphire notes").
