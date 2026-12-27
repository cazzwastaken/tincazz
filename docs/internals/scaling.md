# Scaling: shards and the single process

Tincazz runs as one process with one gateway connection. Nothing sets `shards` in `src/client.ts`,
so discord.js uses a single shard. Read this before the bot nears 2,000 servers, or before adding
state that more than one process would have to share.

## What Discord requires

Discord refuses a gateway connection without sharding once a bot is in 2,500 servers. The limit is
on servers per connection, not on processes.

## The route: internal sharding, still one process

Set `shards: 'auto'` in the client options of `createClient` (`src/client.ts`): discord.js then
opens as many gateway connections as Discord recommends, all inside this process, with one cache,
one database connection and the same listeners. Do it before about 2,000 servers, so the change
is tested well ahead of the limit.

Nothing listed below has to change for that, because everything stays in one process. What to
check when turning it on:

- `gatewayReady` (`src/features/health/watchdog.ts`) already reads every shard of `ws.shards`,
  and `src/listeners/gateway-events.ts` logs per shard.
- `test/client.test.ts` and the heartbeat and watchdog tests still pass.
- Memory: caches grow with servers. Messages are bounded by `cacheLimits`; members are not, on
  purpose (root AGENTS.md, "Discord and Sapphire").
- SQLite on the event loop and the image jobs (`limits.concurrency`) are the next limits, not the
  gateway.

## What assumes a single process

Several processes (a `ShardingManager`, or more than one container) would break these. Each needs
a shared store or a single owner first.

Work that must run once, not once per process:

- The scheduler's jobs (`startJobs` in `src/listeners/ready.ts`; last runs are in `job_runs`, but
  the claim is an in-memory `running` set), the database backup job among them.
- The giveaway runner's scan every second (`giveaway.scanMs`) and the Hall of Fame recovery timer.
- The reminder delivery timer and the timed ban timer (`startReminderTimer`,
  `startTempBanTimer`).
- The presence rotation and the heartbeat file.

State held in memory, which another process would not see:

- Game animation locks and per-channel frame budgets (`animation/busy.ts`, `animation/budget.ts`).
- Pending `/purge` prompts (`moderation/purge-requests.ts`) and Confirm prompts
  (`ui/confirm.ts`).
- Coinflip challenge cards and their expiry timers (`coinflip/challenges.ts`).
- Bulk role runs (`roles/bulk.ts`).
- The cached settings row (`settings/cache.ts`) and the chat reward cooldowns
  (`economy/chat.ts`): both are dropped by triggers on the bot's own database connection, so a
  second process writing the same file would leave them stale.
- Message snapshots for the delete log (`moderation/message-snapshots.ts`) and the log tamper
  bursts (`moderation/log-tamper.ts`).
- Synced card timers and edit chains (`ui/card-sync.ts`).
- Per-member moderation locks (`moderation/member-locks.ts`), the anti-nuke window
  (`antinuke/tracker.ts`), the join gate's kick queues (`gate/kick.ts`), the honeypot guard
  (`honeypot/guard.ts`), the join and leave log's held leaves and bursts (`moderation/join-log.ts`)
  and ticket activity (`tickets/activity.ts`).
- Sapphire's command cooldown buckets (the image cooldown among them), the prefix cooldown
  notices (`listeners/command-denied.ts`) and the AI chat rate limits (`ai-chat/limits.ts`).

SQLite itself is opened by one process: several would need one writer or another database.
