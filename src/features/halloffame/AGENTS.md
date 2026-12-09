# halloffame: reaction-triggered Hall of Fame

Config (threshold 2-50, caps, tiers, timings). The store holds settings, exempt channels and one
entry per source message: a claim made before sending, the posted card, a tombstone when staff
delete it, the peak count, and `uploaded_images` for tracking which images the card displays. Also
pure eligibility (the guards and their `guardNotes`), distinct-people scoring, content and quoting
helpers, the blocked-channel reasons for the config log (`blocked.ts`), the card and intro
renderers (`cards.ts`, images re-uploaded), the `HallDiscord` port and its discord.js
implementation (REST fetches, downloads), the debounce, queue and per-message lock (`queue.ts`),
the runner (induct, sync edits and peak, drop posts of deleted originals, adopt or release claims
abandoned mid-post) and the `/settings halloffame` handlers (`settings.ts`, kept out of
`commands/` so Sapphire does not load them) and the `hx:*` custom IDs of the multi-channel exempt
select.

## Where to change things

`config.ts` (limits, tiers, timings), `eligibility.ts` (guards and `guardNotes`, repeated by the
intro card, `/help` and the docs), `cards.ts` for the card, `settings.ts` for
`/settings halloffame`, then `test/*halloffame*.test.ts`, the `/help` page, `docs/halloffame.md`.

## Discord notes

- Needs View Channel, Send Messages, Attach Files and Read Message History in the hall channel
  (`/settings halloffame set` checks all four and `/settings show` warns; the history permission
  is for finding an abandoned card again after a crash) and View Channel and Read Message History
  in every channel it inducts from (otherwise the channel is skipped and remembered as unreadable
  for 10 minutes).
- Reactions, edits and deletes come from raw gateway events (`halloffame-events.ts`), so uncached
  messages work, and the message and its reactors are fetched over REST. It needs no new intent:
  Guilds, GuildMessages and GuildMessageReactions are already on.
- Messages from bots, apps and webhooks (including this bot's own giveaways and cards) are never
  inducted and bot reactions never count: `onReactionAdd` drops reactions whose `messageAuthorId`
  is a known bot (`HallDiscord.isKnownBotUser`, cached users only, best effort, plus the authors a
  fetch already showed to be bots), and the fetched message stays the source of truth (`bot`,
  `webhook` and the message type in `eligibility.ts`, set up in `fetchMessage`). Keep
  `test/halloffame-bots.test.ts` passing when touching any of it.
- The guards (audience, NSFW to non-NSFW, private threads) live in `eligibility.ts` and are
  explained to users from `guardNotes`.
- The audience guard compares who can view each channel (roles, `@everyone` included, and members
  with an allow overwrite, from `channelAccess` in `discord.ts`, using the parent's overwrites for
  a thread): a message is posted only when everyone who sees the hall could already see the
  source, every custom role or member whose View Channel the source denies by overwrite is denied
  on the hall too (role denies combine per member in Discord, so judging roles one at a time
  misses them), and the hall allows no role by overwrite that the source does not when the source
  denies a role. A member the hall allows by name is covered only while `@everyone` can see the
  source and it denies neither that member nor any role. Unknown audiences or overwrites fail
  closed.
- It is conservative, not a guarantee: exempt channels are the hard block for private channels.
  Known exceptions, documented for staff to exempt: it reads View Channel only, so channels whose
  history is restricted by a Read Message History deny and the text chat of voice or stage
  channels (where Connect may be needed) are not understood.
- `test/halloffame-permissions.test.ts` checks it against discord.js' own permission math.
- The moderation message logs reuse this guard (`moderation/message-audience.ts`), so a change to
  `audienceCovers` or `channelAccess` also affects them (`test/moderation-audience.test.ts`).
