# scheduler: the hourly tick that runs periodic jobs

`startJobs` (`runner.ts`) runs once from `src/listeners/ready.ts` with the list of every job: it
ticks at once, then every `scheduler.tickMs` (an hour). There is no other scheduler: a feature that
needs to act within seconds keeps its own timer (giveaways, reminders, timed bans).

## A job

A `Job` is `{ name, everyMs, run(client, now) }`.

- `run` returns `true` only when it finished. `false` (or a throw) is logged as a warning and the
  run is **not** recorded, so the job runs again on the next tick: return `false` when a server
  could not be read, and make every run safe to repeat.
- The last finished run of each `name` is a row in `job_runs`, so a restart does not run a daily
  job again. A job is due `everyMs` after it, less a minute (`earlyTickSlackMs`): an interval tick
  can fire a few milliseconds early, which would otherwise skip an hourly job for a whole hour.
- `everyMs: 0` runs on every tick, for a job that keeps a schedule per server itself
  (`member-reconcile` writes its own `member-reconcile:<guild>` rows in `job_runs`,
  `honeypot-rename` uses the honeypot's rename claim).
- A job still running at the next tick is skipped for that tick, never run twice at once.
- `name` is the key in `job_runs`: renaming a job makes it run again at once.

## Adding one

Export a `Job` (or a `create…Job()` function) from the feature's `job.ts`, add it to the
`startJobs` list in `src/listeners/ready.ts`, and test `run` directly with a stub client.

## Shutdown

Every run goes through `track` (`src/shutdown.ts`), so the shutdown waits for it inside its drain
window, and the function `startJobs` returns is passed to `stopOnShutdown`. A new timer anywhere
follows the same two rules: its stop function to `stopOnShutdown`, its asynchronous work through
`track`. A long job checks members a page at a time (`src/features/roles/AGENTS.md`) and yields
between pages.
