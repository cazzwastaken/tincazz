# Deploying Tincazz

How to run the bot on a VPS with Docker, how deploys from GitHub work, and what to do when
something breaks. For local development see the [README](../README.md).

## How it ships

Every push to `main` that passes CI (lint, typecheck, tests, build) builds a Docker image and
publishes it to `ghcr.io/cazzwastaken/tincazz` (see `.github/workflows/docker.yml`). `v*` git tags
publish versioned images, and every image is also tagged `sha-<commit>`. Only `main` moves `latest`,
never a version tag. The server only needs
Docker, `docker-compose.yml` and a `.env` file.

Before merging or deploying to `main`, do any manual step the change needs: a new intent or
permission in the Developer Portal, a `.env` variable or a `docker-compose.yml` change. Deploys are
automatic and do not roll back on their own. The **Server Members Intent** in particular must be
enabled first: the bot always requests it and cannot log in without it.

Bot permissions: the invite link, its permission integer and what each permission is for are in
the README's [Add it to your server](../README.md#add-it-to-your-server), built from
`botPermissions` in `src/features/install/permissions.ts`. What each moderation command needs
(staff and bot) is in [moderation permissions](moderation.md#permissions). When a change makes the
bot use a new permission, servers that added it earlier must grant it (or open the new invite link
again); `/setup` lists what each server is missing.

After enabling anti-nuke, run `/antinuke status` to check its permissions and role hierarchy. Keep a
mod log configured and allow DMs to reach the server owner. Protection changes are monitored only
while the bot is online; if the bot leaves or the server is deleted, only the owner DM is attempted.

A running server must grant **Ban Members** before anyone uses `/settings honeypot`.

## CI and dependency updates

- `ci.yml` runs a `static` job (lint, typecheck, build, and `pnpm db:generate --check`:
  the migrations match the schema) and the tests in 4 shards, gathered by the `check` job; on pull
  requests `docker` also builds the image. `nightly.yml` runs the tests daily with a random
  `FUZZ_SEED`; a failure opens the issue "Nightly fuzz run failed" with the seed and the replay
  command, or comments on it while it is open. Close it once fixed.
- `main` takes changes through a pull request with `check` and `docker` green. Keep the `check`
  job's name, and list every job that must pass in its `needs`.
- `docker.yml` (pushes to `main` and `v*` tags) runs CI, publishes the image and, for `main`,
  deploys it. Only its `publish` job may write packages.
- A `main` run acts only while its commit is the tip of `main`, checked at the start, before the
  publish and before the deploy. An older one (a re-run, or overtaken by a merge) skips the rest with
  an "Outdated commit" notice, and the newer commit's run publishes and deploys. So if the newest
  run fails, or its commit was pushed with `[skip ci]`, nothing newer than the last deploy ships:
  re-run it or merge a fix. To go back to an older build, see [Rolling back](#rolling-back), not a
  re-run.
- Actions are pinned to a commit SHA with the version as a comment.
- Dependabot opens weekly pull requests with conventional prefixes (`chore(deps)` for npm,
  `ci(deps)` for actions, `build(deps)` for Docker).
- Node majors are upgraded by hand, only to LTS releases, in `.node-version`, the `engines` of
  `package.json` and the Dockerfile together. Newer images can drop tools the Dockerfile relies
  on: `node:25` no longer ships corepack, so `corepack enable` fails there.

## One-time VPS setup

After [installing Docker](https://docs.docker.com/engine/install/):

```sh
mkdir tincazz && cd tincazz
curl -fsSLO https://raw.githubusercontent.com/cazzwastaken/tincazz/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/cazzwastaken/tincazz/main/.env.example -o .env
chmod 600 .env && nano .env   # set DISCORD_TOKEN
docker compose up -d
docker compose logs -f
```

The first image is published after the first push to `main`. Open the package's settings on GitHub
and set its visibility to **public** (or run `docker login ghcr.io` on the VPS with a token that
has `read:packages`).

The bot and `searxng` publish no ports and only make outbound connections, so a cloud firewall (or
the host's) needs to allow only inbound SSH.

The container restarts automatically after crashes and reboots (`restart: unless-stopped`). It runs
as a non-root user with a read-only filesystem and no extra capabilities, and its logs are rotated
(3 files of 10 MB), so it will not fill the disk.

Image commands run one job per CPU the container may use, two at most: the startup log says how
many (`Image jobs: 1 at a time, ...`). It counts a `cpus:` limit or `docker run --cpus` quota as
well as the VPS's cores. Set `IMAGE_CONCURRENCY` in `.env` only to override it, for example to run
more at once on a larger machine; on one core, two worst-case animated jobs at once can time out.

## Automatic deploys

The `deploy` job in `docker.yml` runs after a successful publish on `main` (not for tags or pull
requests) and SSHes into the VPS to pull the new image and restart the bot. It runs in the
`production` GitHub environment, which holds these secrets:

| Secret            | Value                                                                         |
| ----------------- | ----------------------------------------------------------------------------- |
| `VPS_HOST`        | the server's host name or address                                             |
| `VPS_USER`        | the deploy user                                                               |
| `VPS_SSH_KEY`     | the private key CI logs in with                                               |
| `VPS_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 <host>` output; its first field must match `VPS_HOST` |

On the VPS, create a dedicated `deploy` user in the `docker` group with the compose project in
`~/tincazz`, and give CI a dedicated key restricted to one command in `~/.ssh/authorized_keys`:

```
command="cd ~/tincazz && docker compose pull && docker compose up -d && docker image prune -f",restrict ssh-ed25519 AAAA... tincazz-ci
```

Notes:

- The forced command wins: whatever the workflow passes to `ssh` is ignored, so CI cannot run extra
  steps (such as a health check) over that key. To add one, extend the server-side command (see
  "Report a deploy only once the bot is healthy" below).
- A leaked key can do nothing except redeploy.
- The job does not update `docker-compose.yml` or `.env` on the server. Changing either is a manual
  step on the VPS.
- Set the private key secret from the key file so its formatting survives, never by pasting into
  the web UI: `gh secret set VPS_SSH_KEY --env production < <path-to-private-key>`.
- Never `echo` secrets or enable shell tracing in the job. Keep real hosts, users and keys out of
  the repository, docs and logs.

### Report a deploy only once the bot is healthy

With the command above, the deploy job succeeds as soon as the new container starts, even if the
bot then never logs in. Until the server's forced command waits with `--wait`, each deploy job
carries a warning: it looks for the line Compose prints when the bot turns healthy. To wait for the
image's healthcheck, change the forced command on the VPS (a manual step: CI never edits
`authorized_keys`):

```
command="cd ~/tincazz && docker compose pull && docker compose up -d --wait --wait-timeout 210 && docker image prune -f",restrict ssh-ed25519 AAAA... tincazz-ci
```

- `--wait` waits until every service is running and, where it has a
  healthcheck, healthy, and exits non-zero (failing the deploy job) when one exits, turns
  `unhealthy` or the timeout passes. Check that the server's Compose has both flags with
  `docker compose up --help`. Neither `docker-compose.yml` nor the pinned `searxng` image defines a
  healthcheck for `searxng`, so running is enough for it.
- The bot's healthcheck (`HEALTHCHECK` in the `Dockerfile`: every 30 s, 90 s start period, 3
  retries) passes once the bot is connected and has touched `/app/data/heartbeat`. Checks run every
  30 s from the start, so a bot that connects within a minute is reported healthy at the 30 or 60
  second check. A failing check counts only after the start period, so three failures after it
  make `unhealthy` at about 150 to 180 s, depending on where the checks fall against the start
  period. `--wait-timeout 210` leaves the latest of those checks its 10 s timeout and some slack,
  so the wait ends on Docker's verdict (healthy or `unhealthy`) rather than racing it; 180 could
  cut it off at the very moment of that check.
- The bot removes the previous run's heartbeat as its process starts, before logging in: the file
  lives on the data volume, and a fresh one left by the old container would otherwise make the new
  one look healthy before it connected.
- `docker image prune -f` runs only after a healthy start, so a failed deploy keeps the previous
  image on the server for [rolling back](#rolling-back).
- A bot that exits at start (an invalid token, say) fails the wait within seconds: Compose reports
  the restarting container as unhealthy. Tried locally with Compose 5.8.1, a bad token and a fresh
  heartbeat left on the volume: `up --wait` exited 1 after 4 s and the old heartbeat was gone.
- A failed wait leaves the new container running (and restarting, if it crashes). Read
  `docker compose logs bot`, then fix the cause or roll back.

### Troubleshooting a failed deploy job

Read the log with `gh run view <id> --log-failed`.

- `error in libcrypto` followed by `Permission denied (publickey,password)`: the `VPS_SSH_KEY`
  secret is malformed. Set it again from the key file as above.
- `Host key verification failed`: `VPS_KNOWN_HOSTS` is stale or does not match `VPS_HOST`.
- `Permission denied (publickey)` with a valid key: check ownership and modes of the deploy user's
  home, `~/.ssh` (700) and `authorized_keys` (600) on the server.

## Manual update

```sh
docker compose pull && docker compose up -d
```

`docker compose pull` only updates the image. When a release changes `docker-compose.yml`, fetch
the new file too (the same `curl` as in the setup) before running `up -d`.

## Upgrade notes

### Moderation logging upgrade

The migration preserves existing economy and moderation destinations. Configuration changes now
have a separate route, and a later migration (`0023_backfill_config_log`) sets it to the mod channel
in every server that had a mod log and no config log, so settings changes keep reaching the same
place. To split them, run `/settings logs set` with `type:config` and pick another channel. This is a
one-time copy: at run time there is no fallback, so a server whose config route is cleared later
gets no configuration cards.
Message edit/delete logging starts off; use `/settings logs messages` (it reports how many text
channels pass the privacy check) only after checking who can
read the destination. See the [moderation guide](moderation.md) for rollout and privacy limits.

### Any server and user app

Do these **before merging**, because a merge to `main` deploys automatically:

1. In the Developer Portal, **Installation** tab, enable **User Install** with the scope
   `applications.commands`. Keep Guild Install with `bot` and `applications.commands`: server
   features need the bot.
2. On the **Emojis** tab, upload the reel emojis named `gamba4head`, `gambaCry`, `gambaGrr`,
   `gambaNails`, `gambaRaa`, `gambaSpooked`, `python` and `cpp`. Without them the reels show Unicode
   emojis; uploading later needs a bot restart.
3. Remove `GUILD_ID` from the server's `.env`. It is now ignored, and commands register globally.
   Leave `DEV_GUILD_ID` unset in production.

After the new version is running, clear the old commands registered to the former `GUILD_ID` server
once. First make sure the global commands were registered:

1. The log must **not** contain `Failed to overwrite global application commands`. This prints
   nothing when it does not:

   ```sh
   docker compose logs bot | grep -F 'Failed to overwrite global application commands'
   ```

2. Discord must list the global commands. Replace `<application-id>`, and enter the token at the
   silent prompt. `-H @-` makes curl read the header from stdin, so the token stays out of your shell
   history and the process list:

   ```sh
   read -rs TOKEN
   ```

   ```sh
   printf 'Authorization: Bot %s\n' "$TOKEN" | curl -fsS -H @- https://discord.com/api/v10/applications/<application-id>/commands
   ```

If the log has that line, the request fails or the list is empty (`[]`), **do not clear**: enable
**User Install** in the Developer Portal, **Installation** tab (see the steps before merging). Then
run `docker compose up -d --force-recreate` (a plain restart keeps the old log lines), wait until the
bot is online and check again. If you stop here, run `unset TOKEN`.

Once both checks pass, clear **immediately**: until then the old server context menus show
twice there, and the old copies answer "The
application did not respond". In the same shell, replace both placeholders:

```sh
printf 'Authorization: Bot %s\n' "$TOKEN" | curl -fsS -X PUT -H @- -H 'Content-Type: application/json' -d '[]' https://discord.com/api/v10/applications/<application-id>/guilds/<server-id>/commands
unset TOKEN
```

Also note:

- Data of a server the bot has left is now deleted 30 days after the departure is recorded,
  including servers it left before this upgrade (counted from the first cleanup run, or a week
  later when that run is held back: see [Troubleshooting](#troubleshooting)). Backups are not
  touched.
- As the bot approaches 100 servers, Discord requires app verification, and the privileged
  **Message Content** and **Server Members** intents need approval. Apply early: without Server
  Members the bot cannot log in.

### AI chat

Optional. Set `REFUSELESS_API_KEY` in the server's `.env`, then restart the bot. The model and
the daily budget are set in `src/features/ai-chat/config.ts`; `AI_CHAT_MODEL`,
`AI_CHAT_DAILY_BUDGET_USD` and `AI_CHAT_STREAM` no longer exist and are ignored if left in `.env`. Deploys do not update
`.env`. Each server also turns it on with `/settings aichat`. See [AI chat](ai-chat.md).

Pictures attached to a question are always sent to the model. If the provider rejects a request
with pictures, the bot asks again without them and tells the model it could not see them, so a
model without image support still answers. `AI_CHAT_VISION` no longer exists; remove it from `.env`.

Web search runs in the `searxng` container of `docker-compose.yml`, which is a manual step like any
compose change: fetch the new file (it needs Docker Compose 2.23.1 or newer, for the inline
`configs` content; an older one rejects the whole file), add `SEARXNG_URL=http://searxng:8080` to
`.env`, then run `docker compose up -d`. Until you do, the bot runs but answers without the web.
`BRAVE_SEARCH_API_KEY` is gone and now ignored: remove it from `.env`. The container publishes no
port and makes its own secret key at each start, so there is nothing to configure. The image tag is
pinned; bump it by hand to update SearXNG. Check it with
`docker compose exec searxng wget -qO- 'http://127.0.0.1:8080/search?q=test&format=json'`.

### Polls removed

**`/poll` and `?poll` are gone**, and the `polls` and `poll_votes` tables are dropped by migration
`0035_remove_polls`. Poll messages already posted stay in Discord as plain messages; their Close
poll button answers privately that it is from an older version of the bot. Use Discord's built-in
polls. The migration deletes data, so the pre-migration snapshot (see Backups) is the way back.

### Jackpot role

**The gamba jackpot role is no longer hard-coded.** It is now a per-guild setting, so after
deploying this version no jackpot role is awarded until staff run `/settings jackpot set` in each
server (with a role the bot's highest role sits above, and Manage Roles granted).
Jackpots still pay the pot; only the role is skipped until it is set.

### Server prefix

`COMMAND_PREFIX` is now the default prefix rather than the only one: staff with Manage Server can
replace it in their server with `/settings prefix set` (and go back with `/settings prefix clear`),
stored in `guild_settings.command_prefix` by migration `0047_guild-prefix`. DMs and servers that
never set one keep `COMMAND_PREFIX`, so nothing changes until a server opts in. Slash commands and
`@Tincazz` mentions work whatever the prefix.

## Backups

The SQLite database lives on the `tincazz-data` Docker volume, mounted at `/app/data` (the only
writable path in the container). The bot protects it in two ways, both into `/app/data/backups/`
(consistent copies that include the WAL: `VACUUM INTO` before a migration, SQLite's online backup
for the daily one):

- **Before a migration.** When a start has pending migrations on an existing database, the bot
  writes `pre-migrate-<time>.db` first (the newest 5 are kept, and each is deleted after 7 days
  however few there are). If that snapshot cannot be
  written, for example because the disk is full, the bot **refuses to start** and the log says
  `Not migrating`. Free some space and restart; nothing was changed. This is what makes an
  automatic deploy of a bad migration recoverable.
- **Daily.** The scheduler writes `daily-<time>.db` about once a day (the newest 7 are kept).

Both live on the same volume as the database, so they do not survive losing the volume or the host,
and a pre-migration snapshot is gone a week after its deploy: rolling back a migration older than
that needs a copy kept elsewhere.

### Off the machine

Copy the snapshots off the host on a schedule, for example from cron in the compose project
(replace the destination):

```sh
rm -rf ./tincazz-backups &&
  docker compose cp bot:/app/data/backups ./tincazz-backups &&
  rsync -a ./tincazz-backups/ <user>@<backup-host>:<path>/
```

Do not add `--delete`: after a lost volume the bot starts with an empty database, and mirroring its
first snapshot would delete every good copy. Prune the backup host by age yourself, and stop pruning
when no new snapshot arrives. The copies hold everything the database does: restrict
who can read them, encrypt them where the storage is not yours, and remember that data the bot has
deleted lives on in them ([privacy](privacy.md)).

### Test a restore

A backup you have never opened may not restore. Now and then, on the backup host, check a **copy**
of the newest snapshot (needs `sqlite3`). This never touches the bot's database or volume:

```sh
work=$(mktemp -d)
cp "$(ls <path>/daily-*.db | sort | tail -n 1)" "$work/restore-test.db"
sqlite3 "$work/restore-test.db" 'PRAGMA integrity_check;'    # must print: ok
sqlite3 "$work/restore-test.db" 'SELECT count(*) FROM __drizzle_migrations; SELECT count(*) FROM wallets;'
rm -rf "$work"
```

### Restore

To restore, stop the bot, put the snapshot in place of the database and start it again. Delete the
`-wal` and `-shm` files next to the database first, or SQLite will replay old writes onto the copy
(the volume is named `<project>_tincazz-data`, see `docker volume ls`; the `node` user in the image
has ID 1000):

```sh
docker compose stop bot
docker run --rm -v <project>_tincazz-data:/data alpine sh -c \
  'rm -f /data/tincazz.db-wal /data/tincazz.db-shm && cp /data/backups/<snapshot>.db /data/tincazz.db && chown 1000:1000 /data/tincazz.db'
docker compose up -d
```

A manual copy is still possible:

```sh
docker compose exec bot node -e "require('better-sqlite3')('/app/data/tincazz.db').backup('/app/data/backup.db')"
docker compose cp bot:/app/data/backup.db .
```

## The hourly runtime line

Every hour the bot logs one line about its own process. It holds numbers only: no IDs, no names,
nothing a user wrote. The first comes an hour after a start. Read them with:

```sh
docker compose logs bot | grep -F 'runtime:'
```

```text
runtime: uptime_s=3605 loop_p50_ms=20.1 loop_p99_ms=27.2 loop_max_ms=48.8 rss_mb=210 heap_used_mb=80 heap_total_mb=96 image_running=0 image_queued=0 image_finished=12 image_refused=1 gateway_ping_ms=42
```

| Field                                       | Meaning                                                                                                                                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uptime_s`                                  | Seconds since the process started. A drop means it restarted.                                                                                                                                             |
| `loop_p50_ms`, `loop_p99_ms`, `loop_max_ms` | How long the event loop took to come around, since the line before. It is sampled every 20 ms, so **20 is idle, not 0**. A high max alone is one stall, for example a backup.                             |
| `rss_mb`                                    | Memory the process holds. It moves with image work. A rise on every line for days, with `heap_used_mb`, is a leak.                                                                                        |
| `heap_used_mb`, `heap_total_mb`             | The JavaScript part of it.                                                                                                                                                                                |
| `image_running`, `image_queued`             | Image jobs at that moment.                                                                                                                                                                                |
| `image_finished`, `image_refused`           | Image jobs that ended (failed ones too), and that were turned away because the user had one running or the queue was full, since the line before. Many refusals: the machine is too small for the demand. |
| `gateway_ping_ms`                           | Discord's answer time on the gateway. `-1` right after a reconnect.                                                                                                                                       |

The line is a warning when `loop_p99_ms` is 100 or more. Idle it is about 21, and it was 27 with two
image jobs running without a break, so 100 means commands were often late in that hour. Look at
what else ran in the log, and at the CPU of the VPS: another service using it slows the loop too. A
stall of over 3 seconds makes Discord show "The application did not respond".

## Troubleshooting

**`docker ps` shows the bot as `unhealthy`.** The image's healthcheck (`dist/healthcheck.js`) fails
when the bot has not touched `/app/data/heartbeat` for two minutes; it does so every 30 seconds
while connected to Discord. Read the log: the bot is probably reconnecting (`Gateway shard 0 lost
its connection, reconnecting`, then `resumed` or `is ready` once it is back). Docker only marks an
unhealthy container and never restarts it, so the bot restarts itself: when the gateway has not
been ready for 5 minutes without a break (counted from the start of the process, so a start that
never connects is covered), or at once when Discord closes the connection for good or invalidates
the session, it logs `Gateway watchdog: ...`, shuts down and exits with code 1, and
`restart: unless-stopped` starts a new container. A bot that stays `unhealthy` for longer than
that is hung in another way: use `docker compose restart bot`, and report the log.

**The log says `Not migrating: could not snapshot the database`.** The pre-migration snapshot
failed, so nothing was changed. See Backups; the cause is usually a full disk.

**The bot restarts in a loop with `SqliteError: unable to open database file`
(`SQLITE_CANTOPEN`).** The container has no writable `/app/data`. The usual cause is an outdated
`docker-compose.yml` without the `tincazz-data` volume: check that `docker compose config` lists it
under `volumes`, replace the file with the current one and run `docker compose up -d`. Also make
sure `DATABASE_PATH` in `.env` is unset or points inside `/app/data`.

**The bot exits at startup and the log mentions disallowed intents (4014).** Enable the **Server
Members Intent** and **Message Content Intent** in the Developer Portal (Bot tab), then restart.

**The log shows `Failed to overwrite global application commands`.** The slash commands and context
menus were not registered with Discord. Check that **User Install** is enabled in the Developer
Portal (**Installation** tab), then run `docker compose up -d --force-recreate`. Do not clear old server commands while this happens (see
Upgrade notes).

**The log shows `guild cleanup:` lines.** The daily job marks servers the bot is no longer in and
deletes a server's data 30 days after it was marked, once Discord confirms the bot is not there.
When too much looks missing at once, it holds back and retries hourly:

- `guild cleanup: the guild cache is empty and <n> servers have data; marking none`
- `guild cleanup: none of <n> known servers is in the cache; marking none`
- `guild cleanup: <m> of <n> known servers are missing from the cache; marking none`: more than 3
  and more than 20% of those not already marked.

**Act on these within a week.** They usually mean a wrong token or database, or a gateway problem.
A block that lasts 7 days (counted from the first held-back run, restarts included) is taken as
real, for example a bot removed while it was offline: the job logs
`guild cleanup: <reason> for over a week; marking them as removed`, and the data is purged 30 days
later if Discord still answers that the bot is not in the server. A token for a different bot gets
exactly that answer. A marked server seen again is unmarked.

The other lines:

- `guild cleanup: could not confirm the bot left server <id>`: the check with Discord failed, and
  the data is kept.
- `guild cleanup: server <id> can still be fetched; keeping its data`
- `guild cleanup: deleted the data of server <id>, removed since <time>`: the purge happened. The
  rows are overwritten in the database file at once; the file itself only gets smaller when over a
  quarter of it is free, and the space is reused until then.

## Rolling back

Set the `image:` tag in `docker-compose.yml` to an earlier build (`sha-<commit>` or a `v*` version),
then run `docker compose up -d`. Switch back to `latest` to follow `main` again. Database
migrations only move forward, so restore a backup if a rollback crosses a schema change.

Rolling back below the `feat(ui): use components for user-facing responses` commit has a second
catch. Since that change, giveaway posts are edited into Components V2 messages, which Discord never
lets be turned back. An older build edits posts with embeds, which Discord rejects with a 400, so
giveaway posts already converted stay uneditable and their results cannot appear on them. Restoring
a database backup does not help: that state lives on Discord.

Rolling back below the giveaways overhaul (migration `0049`) needs the backup taken before it:
older builds cannot read the new giveaway tables. Giveaways created after the upgrade, and entries
made with the **Enter** button, are lost with that backup, and their cards keep buttons an older
build does not answer.
