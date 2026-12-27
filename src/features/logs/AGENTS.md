# logs: log channels, event types and cards

Log channels (`config`, `mod`, `economy`; may share one): event types and cards, fire-and-forget
`sendLog`, economy events (admin adjustments, jackpots and member events).

## Routes

- `config` gets Tincazz settings changes and the alerts about a setting the bot cannot carry out
  and an admin has to fix in settings or permissions: an auto-role or always-role it can't give
  (`autorole_failed`, `alwaysrole_failed`), an always-role something keeps removing
  (`alwaysrole_restore_stopped`), a Hall of Fame channel it can't post from (`hall_blocked`,
  `hall_no_allowed_channels`), `appeals_blocked`, `honeypot_rotation_blocked`, and a setting
  cleared because its channel or role was deleted (`setting_auto_cleared`).
- `mod` gets staff actions and enforcement, including what the bot does to members on its own
  (cases, Discord audit log and AutoMod events, honeypot softbans, role changes, always-roles given
  back, message logs, corrected case reasons, the join and leave log). The alerts about enforcement or members go here too, not to `config`:
  `temp_ban_blocked`, `antinuke_protection`, `escalation_skipped`, `ai_chat_failed`, and
  `reminder_created` (a channel reminder, so staff see who set it).
- Coin events go to `economy`.

There is no fallback between routes, and routine success stays quiet (a bulk role run logs only
when it finishes). Never log Discord errors from log sends (root "Safety").

## Where to change things

Adding a log event: pick the route (`logConfig`, `logMod` or `logEconomy`), add the event type in
`events.ts` and the card in its route's file (`config-cards.ts`, `mod-cards.ts`, `economy-cards.ts`;
giveaway staff cards in `giveaway-cards.ts`, shared line helpers in `card-kit.ts`), and emit after
the transaction.

Giveaways: staff actions and draws (`GiveawayModEvent`: created, ended, rerolled, entrant removed,
cancelled, edited; a null `actorId` means the bot did it) go to `logMod`, coin prizes
(`giveaway_payout`) to `logEconomy`. Prizes are shown through `prizeText` (one line, escaped),
user lists capped at 25; `test/giveaway-log-cards.test.ts` keeps the maximal cards under the
limits.
