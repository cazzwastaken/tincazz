# interaction-handlers: component and modal handlers

One file per handler, auto-loaded, each thin over its feature (the ticket ones over
`features/tickets/interactions.ts`, the giveaway one over `features/giveaways/interactions.ts`).
A handler ignores every custom ID it cannot decode.

Scope: `server` handlers extend `ServerInteractionHandler`; `utility` ones are in
`utilityHandlers` and also work in DMs and in servers without the bot; `dm` ones are in
`dmHandlers`, are pressed in a DM and read the server from the custom ID. The rules for each are in
`src/features/install/AGENTS.md`. A new file gets a row here.

| File                         | Component                                                                        | Scope     |
| ---------------------------- | -------------------------------------------------------------------------------- | --------- |
| `ai-chat-answer-buttons.ts`  | Regenerate and Shorter under an AI chat answer                                   | `server`  |
| `ai-chat-prompt-modal.ts`    | The `/settings aichat prompt` form                                               | `server`  |
| `appeal-open.ts`             | The Appeal button of a ban DM                                                    | `dm`      |
| `appeal-form.ts`             | The appeal form opened from that button                                          | `dm`      |
| `appeal-decision.ts`         | Accept and Deny on an appeal card                                                | `server`  |
| `appeal-deny-form.ts`        | The optional reason form of Deny                                                 | `server`  |
| `appeal-history.ts`          | The appeal card's History button                                                 | `server`  |
| `caption-modal.ts`           | The "Caption message" context menu's modal                                       | `utility` |
| `coinflip-buttons.ts`        | The coinflip cards' buttons                                                      | `server`  |
| `confirm-buttons.ts`         | Confirm and Cancel of a destructive staff command (`features/ui/confirm.ts`)     | `server`  |
| `dice-buttons.ts`            | The dice card's buttons                                                          | `server`  |
| `dice-call-select.ts`        | The dice Change call menu                                                        | `server`  |
| `economy-buttons.ts`         | Collect and Remind me on the daily card (owner only)                             | `server`  |
| `gamba-buttons.ts`           | The gamba card's buttons                                                         | `server`  |
| `gate-verify.ts`             | Verify on the join gate panel                                                    | `server`  |
| `giveaway-buttons.ts`        | Enter, Entrants, Details, the private Leave and paging, the announcement's Claim | `server`  |
| `hall-allow-select.ts`       | The Hall of Fame allow channel select                                            | `server`  |
| `help-components.ts`         | The `/help` buttons and topic menu                                               | `utility` |
| `leaderboard-components.ts`  | Leaderboard paging and category select                                           | `server`  |
| `message-log-user.ts`        | Get User ID on a message log                                                     | `server`  |
| `mod-history-buttons.ts`     | Older and Newer on a `/history` page                                             | `server`  |
| `mod-purge-buttons.ts`       | Confirm and Cancel of `/purge`                                                   | `server`  |
| `quote-restyle.ts`           | Next and Surprise me on a quote (its maker only)                                 | `server`  |
| `reminder-buttons.ts`        | Snooze and Stop on a reminder                                                    | `utility` |
| `reminder-modal.ts`          | The "Remind me" form                                                             | `utility` |
| `role-panel-buttons.ts`      | A role panel's buttons                                                           | `server`  |
| `role-panel-menu.ts`         | A role panel's menu                                                              | `server`  |
| `settings-section-select.ts` | The `/settings show` section menu                                                | `server`  |
| `setup-components.ts`        | Every `/setup` control                                                           | `server`  |
| `shop-components.ts`         | Every `/shop` control (owner only)                                               | `server`  |
| `ticket-open.ts`             | A ticket panel's buttons                                                         | `server`  |
| `ticket-menu.ts`             | A ticket panel's menu                                                            | `server`  |
| `ticket-form.ts`             | The ticket intake form                                                           | `server`  |
| `ticket-controls.ts`         | Claim, Unclaim and Close in a ticket                                             | `server`  |
| `ticket-close-form.ts`       | The close reason form                                                            | `server`  |
| `welcome-components.ts`      | The setup welcome's menu and buttons, which open a private setup card            | `server`  |

`quote-restyle.ts` is a server handler although quotes work elsewhere: it fetches the message again.
