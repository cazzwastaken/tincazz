# raid: tools staff run by hand during a raid

`/raid` (`src/commands/admin/raid.ts`, Manage Server, slash only): `pause` and `resume` invites and
DMs between members, `status`, and `ban` for up to 200 pasted users. Nothing here starts by itself
(`docs/decisions.md`). Staff guide: `docs/moderation.md`, "During a raid".

## Where to change things

- `config.ts`: limits. `targets.ts`: reads the pasted list. `authority.ts`: what the staff member
  and the bot need, and one run per server and tool (`onePerServer`).
- `lookups.ts`: which targets are members, and which are banned. `check.ts`: every check of a mass
  ban (`checkMassBan`). `ban.ts`: the command and its prompt (`massBanConfirm`). `run.ts`: the
  cases, the one request, the outcome.
- `pause.ts`: `pause`, `resume` and `status`.
- Then `test/raid-*.test.ts`, `test/fuzz-raid-targets.test.ts` (stubs in `test/support/raid.ts`),
  `docs/moderation.md`, `docs/moderation-live-test.md` and the `/help` moderation page.

## Mass ban

- The same checks run at the command and at Confirm (`checkMassBan`), and once more from the cache
  when the request leaves (`problemNow` in `run.ts`). A new rule goes in `massBanTargetProblem`
  (one target) or `raidStaffProblem` and `raidBotProblem`, so all three get it.
- Confirm may drop users the prompt named, never add one. A list over the limit is refused, never
  cut, and every user left out is counted with a reason.
- It must not be a way around anti-nuke: each ban counts like one `/ban` (`countNukeAction`), and a
  list bigger than what the staff member has left (`nukeAllowance`) is refused whole. Only the owner
  and trusted members have no limit; alert mode does not lift it.
- One case per user, reserved in one transaction before the request, keyed
  `raid:<command interaction>:<user>` (`massBanInteractionId`). A repeated request finds them and
  sends nothing. The audit reason starts with the case prefix, so `moderation/rest.ts` never retries.
- `bannedUsers` become `applied`, `failedUsers` `failed`, and a user in neither list, or a lost
  answer, `unknown`. All are saved in one transaction. If that fails they stay pending, and the
  startup recovery marks them `unknown`. Nothing is ever sent again by the bot.
- Discord lists users who were already banned as failed, so they are looked up and left out first.
  When it can ban nobody it answers with error 500000 instead of two lists.
- Per-user guards are taken all at once without waiting; a user another action holds is skipped.
  So no order can deadlock. The run is wrapped in `track`: a shutdown waits for it.
- No DM to anyone, so no Appeal button either; `/case` says so. One `mass_ban` card for the list.

## Pauses

- The pause lives in Discord and ends itself, so there is no table, timer, case or Confirm prompt. A
  crash after the request only loses the mod log card.
- Always send both fields: Discord does not document what leaving one out does. The other pause is
  read fresh first, and `onePerServer` stops two changes from undoing each other.
- The end counts from the interaction's own time, so a fast host clock can't pass Discord's 24 hours.
- The server feature `INVITES_DISABLED` (paused in Server Settings, no end) is another switch:
  `status` shows it, `resume` does not clear it.
