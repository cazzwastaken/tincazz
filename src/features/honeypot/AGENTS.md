# honeypot: per-guild honeypot channel

The softban trigger (`trigger.ts`) with its in-memory guard (and the moderation per-member guard),
the bot-wide DM budget (`dm-budget.ts`), the warning card and its sync (`cards.ts`,
`card-sync.ts`: debounced edits, re-posted when deleted), the store, the channel checks
(`channel.ts`, including what `@everyone` lacks to post there), the name list and name parsing
(`names.ts`), renames and the hourly rotation job (`rename.ts`) and the `/settings honeypot`
handlers (`settings-command.ts`, kept out of `commands/` so Sapphire does not load them).
User-facing behaviour is in [docs/honeypot.md](../../../docs/honeypot.md); keep it in step. The guard also
tells the leave log that a leave was a softban (`softbannedAround`).

## Rules

- A message counts against its author, or for the reply of an app installed only on the user's
  account (`interactionMetadata`, `userInstalledOnly`) against the member who used it
  (`honeypotCulprit`), only when that member is the one who installed it: the `UserInstall` owner
  is the authorizing user's ID, while `user` is whoever triggered the interaction (a button on
  someone else's app message has a different presser, who must never be softbanned). A
  server-installed bot's replies, and an app's reply to anyone but its installer, are ignored like
  any bot. Webhooks, system messages and bots are ignored before any member lookup (a webhook's
  would be a 404 on every message). Then the member is fetched when uncached or behind an app (the message's `member` is the app's),
  `fetchCulprit`: Unknown Member means they left, any other fetch error fails closed
  (`memberUnchecked`) so a moderator is never taken for a plain member. The DM goes to that member, and the
  app's message is deleted after the softban because the ban wipe does not cover it. This bot's
  own messages are always ignored.
- The user's ban is read (forced) after the DM, right before `bans.create`: banning someone already
  banned succeeds, and the unban would lift the ban staff placed. Only Unknown Ban continues.
- The listener returns the handler's promise and tracks the log, so a shutdown never stops between
  the ban and the unban.
- Both DMs name the server as `src/features/ui/AGENTS.md` says, never by the raw name.
- The bot-wide DM budget (`takeDm`) is for softban DMs only. Exempt members' DMs have their own
  per-member cooldown (`tryNotify`, `notifyCooldownMs`), so staff posting there can't use up the
  DMs meant for a raid.
- The kick count and last catch are written in one upsert (`incrementKicks`). The card shows the
  last catch as a `<t:…:R>` timestamp, so time passing never needs an edit.
- Names on the list must tell people not to post, must not contain "honeypot", and must be valid
  text channel names (`test/honeypot-names.test.ts`). Typed names go through `parseChannelName`
  (fast-check tested).
- Renames: at most one per `renameCooldownMs` per server, claimed in the database before the
  request (`claimHoneypotRename`), sent through `withModerationDispatch({ retryRateLimit: false })`
  so a 429 fails at once instead of discord.js waiting minutes. A 429 or a refusal gives the claim
  back (nothing changed), manual or scheduled, and so does a `/settings` reply that can't be
  deferred (no request sent). An unconfirmed rename keeps it when staff asked (they check the name)
  but gives it back when scheduled: the claim is also the rotation's clock, so keeping it would put
  the next try a day or a week away; one that did go through is renamed again an hour later.
  Replies and logs use the name Discord saved. Rotation was approved for one channel by staff who could rename it, so a
  move, a clear or a channel delete turns it off in the store (`writeHoneypot`,
  `clearHoneypotChannelEverywhere`). Staff and the bot both need Manage Channels in the channel.
  Scheduled renames are routine and stay quiet; a refused one, a honeypot channel missing
  from a cached server (`honeypotRotationChannelMissing`), or `unconfirmedRenamesBeforeAlert` (3)
  unconfirmed ones in a row (`honeypotRenamesUnconfirmed`; the count is in memory, per server,
  reset by any answer from Discord, even a rate limit or a refusal, or a run blocked before
  asking, and a restart starts it over, which only delays the alert by a
  few hours) posts one
  `honeypot_rotation_blocked` config card per episode (`honeypot_rotation_blocked` column, shown
  in `/settings show`, cleared by a working rename or a rotation change). The job pauses only
  after a server that sent Discord a request, and reads each server's rotation and channel again
  right before its turn, since staff may rename, move or stop it during those pauses.

## Discord notes

The bot needs Ban Members, and so does the staff member running `/settings honeypot set` (it
softbans on their behalf). The bot also needs View Channel, Send Messages and
Manage Messages in the honeypot channel, and Manage Channels there to rename it. It softbans with
`deleteMessageSeconds: 3600` and cannot ban members whose highest role is at or above the bot's.
Its ban and its message deletes are marked as the bot's own first (the rule is in
`src/features/moderation/AGENTS.md`). Channel renames are not counted by anti-nuke or
logged from the audit log.
