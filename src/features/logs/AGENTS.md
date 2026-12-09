# logs: log channels, event types and cards

Log channels (`config`, `mod`, `economy`; may share one): event types and cards, fire-and-forget
`sendLog`, economy events (admin adjustments, jackpots and member events). Which route gets what
is in the root "Logs".

## Where to change things

Adding a log event: pick the route (`logConfig`, `logMod` or `logEconomy`), add the event type in
`events.ts` and the card in `cards.ts`, and emit after the transaction.
