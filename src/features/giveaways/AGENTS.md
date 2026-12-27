# giveaways: button giveaways, drops, rewards and the runner

Player and staff guide: `docs/giveaways.md` (keep it in step with every behavior change, with the
`/help` giveaways page in `features/help/pages/giveaways.ts`).

## Files

- `config.ts`: every limit (`giveaway`, each with its reason), button labels and emojis, timing
  (`scanMs`, `debounceMs`, `oldCardMs`, `oldCardRefreshMs`, retries), and the option hints.
- `inputs.ts`: pure parsers for options (prize, durations, winners, description, `start-in`,
  `claim-within`, ages, role lists, bonus lists, repeat, coin prize); each returns null on bad
  input. `parseRoleList` does not check the roles exist: `create.ts` does.
- `requirements.ts`: `evaluateEntry` (the one rule check, at entry and at the draw),
  `entryChecklist` (the ✅/❌ lines), `describeRules` (the card's lines), facts from a cached or an
  API member. Pure.
- `draw.ts`: `drawWeighted`, `drawVerified` (re-verifies each pick, drops failures, continues, and
  after enough failures lets `narrowing` cut the rest of the pool once) and `poolFingerprint`.
  Pure; the runner passes `randomInt` from `node:crypto`.
- `loyalty.ts`: the loyalty bonus (`giveaways.loyalty`): `loyaltyBonus` (pure), the message counts
  read from the ledger's `chat` rows, and `drawPool`, `drawTotals` and `memberLoyalty`.
- `store.ts`: every write of `giveaways`, entries and winners, and most reads (`loyalty.ts`
  reads entries for its sums, `create.ts` looks a replayed command up by `creationId`, and
  `settings.ts` owns `giveaway_blocks` and the settings columns). A multi-statement change is one
  transaction; every status change is guarded by the status it was read with.
- `settings.ts`: the server's manager role, default ping role, winner DMs, loyalty default and blocklist;
  `settings-command.ts` is `/settings giveaways`.
- `create.ts` (`create`, `drop`), `manage.ts` (every other subcommand and the staff check
  `giveawayStaffProblem`) and `autocomplete.ts`: the `/giveaway` command's logic
  (`commands/admin/giveaway.ts` only builds options and dispatches).
- `cards.ts`: the public card for every status, the announcement, the winner DM, the staff and
  private cards. `custom-ids.ts`: `gw:e|l|p|d|c:<guild>:<giveaway>[:<page>]`.
- `interactions.ts`: the buttons (thin handler: `interaction-handlers/giveaway-buttons.ts`).
- `runner.ts`: the per-giveaway state machine and the 1-second scan (`startGiveaways`, from the
  ready listener). `discord.ts`: its REST calls. `reroll.ts`: `/giveaway reroll`.
- `job.ts`: the daily `giveaway-prune` job (entries `entryRetentionMs` after the end).

Listeners: `giveaway-events.ts` (a deleted post makes its unfinished giveaway `deleted`, from raw
events so uncached posts count) and `giveaway-member-leave.ts` (a leaver's entries in open
giveaways go). `cleanup.ts` (run by `role-delete.ts`) clears a deleted role from the giveaway settings.

## Lifecycle

Statuses only move forward: `scheduled` → `publishing` → `open` → `ended`, or `cancelled` /
`deleted`. `nextSyncAt` is the one scheduling column: the scan syncs every row due, at most
`maxConcurrentSyncs` at once, open ones past their end first. An entry-count change only
brings `nextSyncAt` forward (`requestGiveawayCardRefresh`, debounced by `cardRefreshAt`): the
open step compares the count. Any other change to the card or the result must also clear
`cardSyncedAt`, as the writes in `store.ts` do.

`syncGiveaway` takes one row as far as it can go now (`advance`, up to `maxSteps`):

- `scheduled`: waits for `startsAt`, then `startScheduled` gives it a fresh snowflake
  `creationId` so the history scan below stays short.
- `publishing`: posts the setup note (with the only ping), edits it into the card, and opens it
  (`endsAt` = the card edit's time + duration).
- `open`: imports legacy reactors once (`legacyReactions`), refreshes the card when the entry
  count moved, draws at `endsAt`.
- `ended`: delivers each part once (`deliver`): the ended card; then per round not announced
  yet, the winner role, the announcement, the winner DMs; then the repeat and claim deadline
  redraws.
- `cancelled`: edits the card to say so (posts the note first if it was publishing).

## Idempotency (every step can run again after a crash)

- **Lease**: `hold` sets `nextSyncAt` to a retry time before any Discord call, so the scan leaves
  the row alone; `schedule` keeps an earlier `nextSyncAt` someone set meanwhile (an entry, an
  edit, a claim). A failure re-arms `nextSyncAt` (access errors back off from 5 minutes to an hour).
- **Posting**: the setup note carries `creationId` as its nonce (`enforce_nonce`), and before
  posting `recoverOrPostGiveaway` scans the channel back to the creation snowflake for a note
  Discord already accepted. The opening time is read back from the card's `edited_timestamp`.
- **Draw**: `recordDraw` ends the giveaway, writes the winners and pays coins in one transaction,
  only while it is still `open`. Rerolls and claim redraws (`recordReroll`, `recordClaimRedraw`)
  only apply at the `round` they read (else `busy`), and throw (rolling back) if a new winner was
  ever drawn before.
- **One-shot actions are stamped in the database**: the announcement per round (`announcedRound`,
  plus a per-round nonce from `announcementNonce`), each DM before it is sent (`markDmAttempted`,
  never retried, so a 50007 is final), each claim (`claimPrize`, a guarded update), the repeat
  (`repeatedAt`, in the same transaction as the new row).
- **Card edits**: `cardSynced` records an edit only if nothing changed while it was in flight,
  else the card stays dirty. A post older than `oldCardMs` is edited at most every
  `oldCardRefreshMs` (Discord's 30046 limit on old messages); 30046 and the write rate limits are
  not errors (`isCardEditLimited`), the edit just waits.

## Invariants

- The only code that mints giveaway coins is `addWinners` in `store.ts`, reached from `recordDraw`
  and from the entry that fills a drop (`enterGiveaway`), both through `creditGiveawayPrize`
  (`features/economy/giveaway.ts`) inside their transaction. Coin giveaways cannot be rerolled,
  never take a claim window and never repeat (a recurring mint would be a new faucet; create and
  edit refuse it); raising a coin giveaway's winners needs Manage Server like creating it.
- A repeat's next run (`spawnRepeat`) ignores `maxLivePerServer` on purpose: it is never refused,
  and a run must be shorter than its interval, so at most one run per series is live.
- Claim windows: a round past `maxClaimRedraws` (rerolls count) is final and its winners get no
  claim deadline, since nothing could replace them. A reroll is refused (`busy`) while the
  previous round is not announced yet (`announcedRound < round`).
- The staff check is `giveawayStaffProblem`; who passes it is stated once, in
  `src/commands/admin/AGENTS.md`. Its refusals and the autocomplete never tell a non-staff member
  which giveaway numbers exist.
- An explicit `ping` role that is not mentionable needs Mention Everyone for both the bot and the
  host in the channel; the server's default ping role only needs the bot's.
- Every message the bot sends sets explicit `allowed_mentions`: the setup note allows only its
  ping role, the card none, the announcement only that round's winners, DMs none.
- Entrants are verified over REST at every draw, reroll and claim redraw (`drawWinners`: still
  entered, `fetchMember`, `rejoinedSince`, `evaluateEntry`); a lookup error other than Unknown
  Member/User throws so nobody is skipped over a passing failure.
- A draw never holds a sync slot for one request per entrant: after `maxRefusedPicks` refused
  picks, `drawWinners` lists the server's members (`memberPages`) and keeps only who qualifies.
  Narrowing may only drop entrants verification would refuse, and there is no cap that ends a draw
  with no winners.
- When deleted required roles leave nobody able to qualify (`unreachableRequiredRoles`, trusting
  the role cache of an available server only), nobody is looked up. `drawWinners` returns the
  `missingRoleIds` it acted on; they decide the reroll refusal `roles-gone`, the log, and the card
  and announcement of that same sync (`Run.rolesGone`). Never work them out again at render time:
  a role deleted after the draw would be blamed, so a later render omits the reason.
- A draw can be slow: claim deadlines and `drawnAt` come from the `clock` read after it
  (`syncGiveaway` and `rerollGiveaway` take one; the scan and the command pass `Date.now`), while
  expired claims are still judged at the sync's `now`.
- A claim window runs from the announcement, which has the only Claim button: `deliver` calls
  `renewClaimWindows` before the card, on every try, for rounds past `announcedRound`.
- Leaving the server ends an entry. `giveaway-member-leave.ts` deletes it; when the bot was offline
  for the leave, `rejoinedSince` finds it by a newer join date, at the draw and on Enter and
  Details. Coming back after the end keeps it for rerolls, as a leave after the end does.
- Every draw, reroll and claim redraw takes its pool from `drawPool`, never `entrantPool`: with the
  loyalty bonus its weights are hundredths of an entry (`giveaway.loyalty.unit`), the bonus added.
- The loyalty bonus is never stored. It is derived from the entry's `joinedAt` and the ledger up to
  `endsAt`, so a reroll weighs everyone as the draw did: keep every input fixed once the giveaway
  ends. It never refuses anyone (the weight is always at least the entries) and never applies to a
  drop. A new way to earn a `chat` ledger row would count as messages here. History pruning
  (`economy/retention.ts`) keeps what bonuses count through `oldestLoyaltyOpening`: a new way to
  draw from an old giveaway, or a count reaching further back, changes that too.
- Picks never repeat: `giveaway_winners` keeps everyone ever drawn (`replaced` included), and the
  redraw pool excludes them all.
- Exclusions (host, sponsor, bots, the server blocklist, blocked roles) are never bypassed; bypass
  roles skip only required roles, ages and boosting.
- Button answers come only from the database (no Discord call first), to answer within 3 seconds.
  A custom ID only names the giveaway; each press reads it again and checks the server.
- `/giveaway remove` (refused once `endsAt` has passed) keeps the member out of that giveaway
  (they cannot enter it again) and is logged to the mod log (`giveaway_entrant_removed`).
  `/settings giveaways block user:` also deletes the member's entries in running giveaways and
  drops.
- Logs are fire-and-forget after the transaction: staff actions and draws to `logMod`, coin
  payouts (draws and filled drops) to `logEconomy`, settings to `logConfig`.
- Rows from before migration `0049` (button entry): `classic`, one winner, no rules; their winner
  was moved into `giveaway_winners` as round 1 (already announced), and open posted ones carry
  `legacyReactions` until the runner imports their 🎉 reactors. Nullable columns (`durationMs`,
  `creationId`, `entryCount`, `messageId`) can be null on old rows: never assume them.

## Where to change things

- A requirement: a field on `giveaways` (or a `giveaway_roles` kind) with a migration, its option
  in `create.ts` and parser in `inputs.ts`, an `Unmet` kind with its text in `requirements.ts`
  (`evaluateEntry`, `entryChecklist`, `describeRules`), whether a bypass role skips it, a copy in
  `spawnRepeat`, the `/giveaway info` card, `docs/giveaways.md` and the help page. Only add what
  the bot can verify from the member at the draw.
- The loyalty bonus: `giveaway.loyalty` in `config.ts` (shares and targets), with the table in
  `docs/giveaways.md`. Changing it also changes rerolls of giveaways that already ended.
- A limit: `config.ts`, its hint text, the option bounds in `commands/admin/giveaway.ts`, and the
  limits table in `docs/giveaways.md`.
- `/giveaway cancel` only cancels from the Confirm button of its prompt (`giveawayCancelConfirm`,
  `ui/confirm.ts`), which repeats the staff, quarantine and channel checks: `id` also matches
  prize text, and a cancelled giveaway stays cancelled.
- A new staff action: `manage.ts`, the staff check through `target` (pass `change: true` so the
  anti-nuke quarantine refuses it), a `GiveawayModEvent` in `features/logs/events.ts`, the
  autocomplete statuses in `autocomplete.ts`.

## Tests

`test/giveaway-*.test.ts` and `test/fuzz-giveaway-ids.test.ts`. `test/support/giveaway-discord.ts`
is a fake REST (`fakeGiveawayDiscord`: messages, members, reactions, errors such as
`unknownMessage` and 30046) for the runner and rerolls; `test/support/giveaways.ts` opens a
giveaway and enters members (`openGiveaway`, `enterAll`); `test/support/giveaway-command.ts` builds
`/giveaway` interactions. Coin prizes are covered in `test/economy-giveaway.test.ts` and an op in
`test/fuzz-economy.test.ts`.
