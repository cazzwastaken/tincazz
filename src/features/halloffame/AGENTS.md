# halloffame: reaction-triggered Hall of Fame

Config (threshold 2-50, caps, tiers, timings). The store holds settings, the allow list (the
channels and categories messages can be inducted from, up to 50 per server) and one
entry per source message: a claim made before sending, the posted card, a tombstone when staff
delete it, the peak count, and `uploaded_images` for tracking which images the card displays. Also
pure eligibility (the guards and their `guardNotes`), distinct-people scoring, content and quoting
helpers, the blocked-channel reasons for the config log (`blocked.ts`), the card and intro
renderers (`cards.ts`, images re-uploaded), the `HallDiscord` port and its discord.js
implementation (REST fetches, downloads), the debounce, queue and per-message lock (`queue.ts`),
the runner (induct, sync edits and peak, drop posts of deleted originals, adopt or release claims
abandoned mid-post) and the `/settings halloffame` handlers (`settings-command.ts`, kept out of
`commands/` so Sapphire does not load them) and the `ha:*` custom IDs of the multi-channel allow
select.

## The runner's files

- `runner.ts`: `createHallRunner` (the job queue, the debouncer, `processJob` and the event entry
  points) and the module's running instance (`startHallOfFame`, `installHallRunner`, the `on*`
  functions the listeners call). Tests and listeners import this file (through `index.ts`).
- `runner-state.ts`: `createHallState`, one `HallState` object per runner with the caches
  (countdowns, last sync and count, breakdowns, bot authors, image retries, deleted channels), the
  failure memory, the blocked notices, the per-message lock, `forget`, `channelInfo` and
  `discardHallMessage`. Also `HallJob`, `HallRunnerDeps` and `keyOf`.
- `induct.ts`, `sync.ts`, `recover.ts`: `induct(state, job)`, `sync(state, entry, job)`, and
  `findPostedCard`, `dropHallEntry`, `deleteHallCard` and `recover`. `runner-cards.ts` has what
  induct and sync share (`tallyReactors`, `cardInput`, image downloads).
- All of them work on the one `HallState` of their runner. Its caches may be destructured, but
  `stopped` is a flag `stop()` sets later: read it as `state.stopped` every time, never through a
  copy. `induct`, `sync` and `dropHallEntry` expect the caller to hold the message's lock.
- Imports go one way: `runner-state` and `runner-cards`, then `recover`, then `induct` and `sync`,
  then `runner`.

## Deleted originals

- The entry goes to `deleting` first (`beginHallDelete`), then the card is deleted, then the row
  (`deleteHallCard`): only once Discord deleted the card or says Unknown Message or Unknown
  Channel. So our own delete event makes no tombstone and a failed delete is not forgotten.
- `deleting` is neither synced, counted nor claimable: everything else acts on `posted` only.
- `recover` tries again at startup and hourly. Only a refusal (`forbidden`, `rejected`) is given up,
  `deleteRetryMs` after the original went.

## Allowed channels

- A message is eligible only when its channel, its parent (for a thread) or its category is in the
  server's allow list (`isAllowed`). An empty list inducts nothing (`no-allowed-channels`); a
  channel outside it is `not-allowed`. The hall and honeypot channels are skipped before the list
  is read and can never be added to it.
- `channelEligibility` is the cheap prefilter run on each reaction from cached facts. Facts marked
  `ancestryUnknown` (an uncached channel, or a thread whose parent is not cached) only have a
  certain `id`: the prefilter never concludes `not-allowed` from them, and the full `eligibility`
  check in `induct()` decides with fetched facts.
- `sync()` runs `eligibility` again, so a post whose channel is no longer allowed is frozen (kept,
  no more edits or peak updates) and follows its original again once the channel is allowed.
- A reaction in a server with a hall channel and an empty allow list sends one
  `hall_no_allowed_channels` config-log event at most once per `blockedNoticeMs` per server;
  `forgetHallFailures` (run by `/settings halloffame set`) resets it with the per-channel notices.
- Deleting an allowed channel or category removes it from every allow list
  (`hallAllowedCleanup` in `cleanup.ts`, run by the channel delete listener) and logs the clean-up.

## Where to change things

`config.ts` (limits, tiers, timings), `eligibility.ts` (guards and `guardNotes`, repeated by the
intro card, `/help` and the docs), `cards.ts` for the card, `settings-command.ts` for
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
- It is conservative, not a guarantee: allowed channels are the hard gate for private channels.
  Known exceptions, documented for staff not to allow: it reads View Channel only, so channels
  whose history is restricted by a Read Message History deny and the text chat of voice or stage
  channels (where Connect may be needed) are not understood. An allowed category covers those too.
- `test/halloffame-permissions.test.ts` checks it against discord.js' own permission math.
- The moderation message logs reuse this guard (`moderation/message-audience.ts`), so a change to
  `audienceGaps` or `channelAccess` also affects them (`test/moderation-audience.test.ts`).
