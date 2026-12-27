# members: departed members

A member who leaves keeps their wallet for `members.graceMs` (30 days), hidden from every board,
then all their rows in that server are deleted. The mark is `wallets.departed_at`.

- `departures.ts`: `markDeparted` (the member-leave listener) and `markPresent` (a returning
  member, from `settings/screening.ts`), each a guarded update that changes only a wallet in the
  other state.
- `reconcile.ts`: `planReconcile` (pure: who to mark, restore or purge) and `reconcileGuild`, which
  catches the leaves and joins the bot was offline for.
- `job.ts`: the `member-reconcile` job. It runs every tick but reconciles a server once a day
  (its own `member-reconcile:<guild>` row in `job_runs`), and only a server with a wallet or a
  social action count.

## Rules

- **An incomplete roster changes nothing.** `reconcileGuild` returns `undefined`, with no write,
  when a page fails or when it listed fewer than `minFetchRatio` (95%) of `guild.memberCount`: a
  partial list would mark present members as departed. The job then reports the run as unfinished,
  so it is tried again next tick. Never lower the ratio to make a run pass.
- **The roster is paged over REST** (`memberPages`, IDs only, a turn of the event loop between
  pages), never `guild.members.fetch()`, which would keep every member cached until the restart.
- **Nobody is purged on the roster alone.** Each candidate is asked for again
  (`confirmPresence`): only Unknown Member or Unknown User deletes, any other error skips them
  until the next run, and one found present is restored. The grace period is checked again inside
  the purge transaction.
- **Purging goes through two functions**: `purgeWallet` (`economy/prune.ts`: wallet, stats,
  ledger, spins, rolls, flips, the pot's last winner) and `purgeMemberActions`
  (`social/counts.ts`). A new table with a row per member of a server must be deleted in one of
  them, or a departed member's ID outlives the 30 days `docs/privacy.md` promises. A column that
  names a member and is kept on purpose is listed with its reason in `notPurged` in
  `test/members-purge.test.ts`, which checks every table both ways.
- Social action counts of users who never had a wallet have no departure mark: their newest count
  stands in, capped per run by `socialLimits` (purges, lookups, failed lookups).
- Anything that ranks or lists players filters on `departed_at` being null
  (`src/features/stats/AGENTS.md`).
- A run that changed something logs one `reconcile_summary` economy event, after the writes.

Tests: `test/members-*.test.ts`.
