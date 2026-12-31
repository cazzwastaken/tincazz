# AGENTS.md

Most folders under `src/`, and `test/`, have their own AGENTS.md: read it before changing that
folder. Put feature detail there or in `docs/internals/`, and state each rule once (sizes are
tested).

## Project

Tincazz is a Discord bot for server games, coins, images and management, in any number of servers,
with utility commands also usable as a user app. Structure and conventions matter more than speed.

Stack: TypeScript (strict), ESM, Node.js 24+, discord.js on the Sapphire framework, SQLite via
Drizzle, zod, sharp, pnpm, Biome, Vitest with fast-check, Docker + GitHub Actions.

Before proposing a removed or rejected feature, read [docs/decisions.md](docs/decisions.md).

## Commands

- `pnpm check`: lint, typecheck, test, build. `pnpm lint` / `pnpm lint:fix` (Biome: TS, JSON and
  Markdown format), `pnpm typecheck` (`src/`, `scripts/` and `test/`), `pnpm build` (to `dist/`).
- `pnpm test test/<name>.test.ts`: one file, 2 to 5 seconds (image rendering files up to a minute),
  so run the files you touch as you go. One test of it: add `-t "<test name>"`, always with the
  file: `-t` alone loads every test file (30 s). `pnpm test` is the whole suite, minutes long (CI
  splits it into 4 shards).
- `pnpm test:changed`: the tests for what differs from `origin/main`, uncommitted files included,
  plus the repo-wide guards. It fails when no test covers a changed source file. `--list` only
  prints them: look first after changing `src/db/schema.ts`, a shared feature or `package.json`,
  which select nearly the whole suite.
- `FUZZ_SEED=<integer> pnpm test ...` replays a failed property test (see `test/AGENTS.md`).
- `pnpm db:generate --name <change>`: a migration from `src/db/schema.ts`. After rebasing onto a
  `main` with a newer one, `pnpm db:regenerate --name <change>`. A rename needs a terminal
  (`src/db/AGENTS.md`).
- `pnpm dev` (tsx watch, loads `.env`) and `pnpm start` (compiled bot) need a real
  `DISCORD_TOKEN`: there is no offline mode, so verify a change with tests, not by running the bot.

## Where to change things

- A slash command: `src/commands/<category>/<name>.ts` (prefix aliases are `aliases` in its
  constructor options), `everywhere` or `serverOnly` for its install types (a utility also goes in
  `utilityCommands`: `src/features/install/AGENTS.md`), logic in `src/features/<name>/`, a test in
  `test/`, its line in `src/features/help/pages/<topic>.ts`, the README feature list and the full
  command with every subcommand in a guide in `docs/` (`test/docs-commands.test.ts`).
- A game: read [docs/decisions.md](docs/decisions.md) first (more casino games are recommended
  against). Then `src/features/<game>/` (`config.ts`, rules, `custom-ids.ts`, cards, a settle as
  `src/features/animation/AGENTS.md` says), a command and a button handler behind
  `gameChannelDenied`, `test/<game>-evaluate.test.ts`, a `/help` topic, `docs/games.md`.
- An image command: `src/commands/image/AGENTS.md` (`runPrefixImage` for the prefix form,
  `imageCooldown` around the others).
- A `/settings` subcommand: a handler `(interaction, deps: SettingsDeps)` in the owning feature's
  `settings-command.ts`, added to `handlers` in `src/commands/admin/settings.ts`; then
  `pnpm test test/settings-registration.test.ts -u`. Rules: `src/features/settings/AGENTS.md`.
- A destructive staff command: a Confirm prompt through `src/features/ui/confirm.ts` (a kind in
  `confirmKinds`, its action in `src/interaction-handlers/confirm-buttons.ts`).
- A scheduled job: a `Job` added to `startJobs` in `src/listeners/ready.ts`
  (`src/features/scheduler/AGENTS.md`, also for work a restart cut off, which is not a job).
- A table: its name in the list in `test/db.test.ts`, whose failure message says what else a new
  table needs (see "Database"). One with a row per member: `src/features/members/AGENTS.md`
  (departed members are purged).
- An env variable: the zod schema in `src/config/env.ts`, `.env.example` (same commit) and
  `test/env.test.ts`. Read configuration only through `parseEnv`, never `process.env` elsewhere.
- Showing or parsing the command prefix: `serverPrefix(guildId)`
  (`src/features/settings/prefix.ts`), never `client.options.defaultPrefix` or a hard-coded `?`:
  `COMMAND_PREFIX` is only the default, and each server can replace it with `/settings prefix set`
  (resolved by `fetchPrefix` in `src/client.ts`). A prefix command's arguments start after
  `args.commandContext.commandPrefix`.
- A new server permission for the bot: `botPermissions` and the README table
  (`src/features/install/AGENTS.md`), and, for a moderation tool, `moderation/permissions.ts`.
- A listener or handler: one file in `src/listeners/` or `src/interaction-handlers/`.

Feature areas: read `src/features/<name>/AGENTS.md` for the folder named, and update its guide.

- Gamba or dice odds: `gamba`, `dice`; `docs/games.md`.
- Coin faucet, or a new way to earn: `economy`; to spend: `shop`. `docs/games.md`, `/help coins`.
- Giveaways: `giveaways`; `docs/giveaways.md`.
- Image source, op, effect, template or quote: `imaging`; `docs/effects.md`, `docs/templates.md`,
  `docs/quotes.md`.
- Social action (`/act`): `social`; `docs/social.md`. Help topic: `help`.
- Hall of Fame: `halloffame`; `docs/halloffame.md`. Honeypot: `honeypot`; `docs/honeypot.md`.
- Moderation: `moderation` and `src/commands/admin/AGENTS.md`. Join gate `gate`, ban appeals
  `appeals`, anti-nuke `antinuke`, `/raid` `raid`; all in `docs/moderation.md`.
- AI chat (prompt, model, prices, budget): `ai-chat`; `docs/ai-chat.md`.
- Role panels (`/rolepanels`): `role-panels`; `docs/role-panels.md`.
- Tickets: `tickets`; `docs/tickets.md`. Reminders: `reminders`; `docs/reminders.md`.
- Leaderboards and `/stats`: `stats`. Log event or route: `logs`. `/settings` or a new per-server
  setting: `settings`. `/setup`: `setup`. `/role`, auto-roles and always-roles: `roles` (auto-roles
  live in `settings`); `docs/roles.md`. Commands usable as a
  user app: `install`.
- Shared: game playback `animation`, cards, names and Confirm prompts `ui`, duration parsing
  `duration`, periodic jobs `scheduler`, data of departed servers `guilds` and members `members`,
  a user's copy of their data `privacy`.

## Before you finish

1. `pnpm check` passes. CI runs the same steps, plus `pnpm db:generate --check`, which fails when the
   schema has changes no migration in `drizzle/` covers.
2. New behavior and bug fixes have tests (`test/AGENTS.md` says which kinds).
3. Docs match the change: the layout below, the README feature list, the `/help` topic, the
   feature's guide in `docs/` (`games.md` for rule changes) and its AGENTS.md, `docs/privacy.md`
   when what is stored or sent elsewhere changes, and `CONTRIBUTING.md` (the human-facing summary
   of these rules) for a changed convention.
4. Commits follow "Git and secrets".

## Layout

A path marked `*` has an AGENTS.md saying what it holds; "Where to change things" says which
feature a topic belongs to.

```
src/
  index.ts        entry point: env, client, image concurrency, login, shutdown, process errors
                  (an unhandled rejection is logged; an uncaught exception exits 1)
  shutdown.ts     `createShutdown` (once, bounded); `track` work, `stopOnShutdown` timers
  cooldown.ts     `cooldownTaken`: gives a command's cooldown back when the run did not count
  healthcheck.ts  Docker HEALTHCHECK entry point (reads the heartbeat file, never starts a bot)
  client.ts       builds the SapphireClient (intents, caches, logger, mention policy, piece path)
  logger.ts       `RedactingLogger`: drops Discord request bodies, masks webhook tokens
  config/env.ts   zod schema for environment variables
  db/             * SQLite schema (Drizzle), `openDatabase`, snapshots
  commands/       one file per command, in folders by category: `admin/` *, `economy/`,
                  `general/`, `image/` *, `misc/` * (games), `stats/`
  features/       plain feature logic, one folder per feature (not auto-loaded); `*` has a guide
    ai-chat/      *
    animation/    *
    antinuke/     *
    appeals/      *
    backup/       the daily `database-backup` job (snapshots into `backups/`, newest 7 kept)
    coinflip/     *
    dice/         *
    duration/     *
    economy/      *
    gamba/        *
    gate/         *
    giveaways/    *
    guilds/       *
    halloffame/   *
    health/       the heartbeat file the healthcheck reads (removed at startup, touched every
                  30 s while the gateway is ready), the gateway watchdog (`gatewayReady`,
                  restart after a long outage) and the hourly `runtime:` log line
    help/         *
    honeypot/     *
    imaging/      *
    install/      *
    logs/         *
    members/      *
    moderation/   *
    presence/     the bot's rotating status
    privacy/      *
    raid/         *
    reminders/    *
    role-panels/  *
    roles/        *
    scheduler/    *
    settings/     *
    setup/        *
    shop/         *
    social/       *
    stats/        *
    tickets/      *
    ui/           * (shared cards, `card-sync.ts`, `confirm.ts`, `names.ts`)
  preconditions/  `BotInServer.ts`: global, refuses non-utility commands without the bot
  interaction-handlers/  * component and modal handlers
  listeners/      * Discord and Sapphire event listeners
assets/           `fonts/` (OFL), `petpet/` hand sprites, `effects/` CC0 overlay sheets,
                  `onboarding/` the welcome banner
drizzle/          generated SQL migrations, committed and shipped in the image
scripts/          what `pnpm test:changed`, `db:generate` and `db:regenerate` run, and the nightly
                  fuzz report; run by tsx, never shipped
test/             * Vitest tests (`test/support/` has shared helpers)
docs/             player, staff and operator guides (`deploy.md`), `privacy.md`, `terms.md`,
                  `decisions.md`, `moderation-live-test.md` (before a moderation rollout),
                  `internals/` (developer detail linked from the guides)
.github/          CI, image publishing, Dependabot, issue forms, PR template, CODEOWNERS
```

Sapphire loads every file under `commands/`, `listeners/`, `interaction-handlers/` and
`preconditions/` automatically (and `arguments/` if added). Do not register pieces by hand. Pieces
export a class extending `Command`, `Listener`, etc. Button state lives in the custom ID (see
`features/gamba/custom-ids.ts`), so handlers must ignore IDs they cannot decode.

## Database

- SQLite through better-sqlite3 and Drizzle. `better-sqlite3` must stay `true` in `allowBuilds` in
  `pnpm-workspace.yaml`, or its native binary is never built.
- Change `src/db/schema.ts`, then run `pnpm db:generate --name <change>` and commit both.
- Migrations from `drizzle/` are applied on startup and only move forward, and a push to `main`
  deploys them with no rollback, so keep each one safe to run once. `openDatabase` snapshots an
  existing database into `backups/` before applying pending ones and throws (the bot does not
  start) when it cannot. `test/db-migration-upgrade.test.ts` runs each new migration on tables that
  hold rows, as production's do: a new NOT NULL column needs a default. More in
  `src/db/AGENTS.md`.
- Coin amounts and timestamps (epoch milliseconds, UTC) are integers.
- Every table with a `guild_id` column is deleted with a departed server's data:
  `src/features/guilds/AGENTS.md`.
- Every column storing a user ID is in `/privacy export` or listed with the reason it is not
  (`src/features/privacy/AGENTS.md`; `test/privacy-export.test.ts` checks it).
- Every column storing a channel or role ID is cleared by a cleanup registered in
  `src/features/settings/cleanup.ts`, or listed with its reason in `notCleared` in
  `test/settings-cleanup.test.ts`, which checks both.
- Per-message reads of `guild_settings` use `cachedGuildSettings`
  (`src/features/settings/AGENTS.md`), dropped by TEMP triggers (`src/db/row-changes.ts`): write
  only through the bot's own connection.

## Discord and Sapphire

- **Prefix commands need `loadMessageCommandListeners: true`** in `src/client.ts`. Without it the
  bot receives messages but never runs a command, and nothing is logged. Do not remove it. A test
  guards this.
- **Mentions are suppressed by default** (`allowedMentions: { parse: [], repliedUser: false }`).
  A command that must ping someone has to opt in explicitly for that message.
- **Slash commands register globally** (updates can take up to an hour) unless `DEV_GUILD_ID` is
  set (one server, development only); install types and contexts apply to global commands only.
  Commands implement `registerApplicationCommands` and `chatInputRun` (plus `contextMenuRun` for a
  context menu). Prefer slash commands for new user-facing features.
- **Intents** (`src/client.ts`): Guilds, GuildModeration, GuildMessages, GuildMessageReactions,
  AutoModerationExecution, MessageContent and GuildMembers. Request only what a feature needs.
  `MessageContent` (prefix commands) and `GuildMembers` (joins, leaves, member fetches) are
  privileged and must be enabled in the Developer Portal (Bot tab). With Server Members off,
  Discord closes the gateway (4014, disallowed intents) and the bot exits at startup.
- **Partials** (`src/client.ts`): `Partials.Message` lets the delete events include an uncached
  honeypot card so it can be re-posted, and `Partials.GuildMember` lets `guildMemberRemove` fire
  for an uncached member (after a restart, say). Do not remove either.
- **Caches** are bounded by `cacheLimits` in `src/client.ts`: messages only. Never limit or sweep
  members: `guild.members.cache` is read as the current membership. A periodic job reads a roster
  in REST pages (`guild.members.list` with `cache: false`, as `memberPages` does), never
  `guild.members.fetch()`, which keeps every member in memory.
- **Connectivity**: never read `client.ws.status` (it stays ready after the connection is lost);
  use `gatewayReady` from `src/features/health/`.
- **Imports**: a piece imports a feature through its `index.ts`, unless the feature's guide keeps
  a file out of it.
- **Rules kept in their guides**: install types and handler base classes
  (`src/features/install/AGENTS.md`); marking the bot's own deletes and ban purges
  (`src/features/moderation/AGENTS.md`); what counts toward anti-nuke
  (`src/features/antinuke/AGENTS.md`); assigning or removing roles
  (`src/features/roles/AGENTS.md`, `src/features/gate/AGENTS.md`).
- **One process**: jobs, timers and in-memory state assume it, and Discord requires sharding at
  2,500 servers: [docs/internals/scaling.md](docs/internals/scaling.md).

## Conventions

- Use `.js` extensions in relative imports (NodeNext ESM), and `import type` for type-only imports.
  `pnpm lint` enforces both (`useImportExtensions` with `forceJsExtensions`, `useImportType`).
- Write erasable TypeScript only (`erasableSyntaxOnly`, so `pnpm typecheck` enforces it): no
  parameter properties, `enum` or `namespace`; use plain fields and a `const` object or a union of
  strings. Sapphire loads pieces with Node's `import()`, which in Vitest strips types
  (`test/support/resolve-ts.ts`) and rejects anything else, so the piece fails to load.
- `/settings` configures, the top-level moderation commands act
  (`src/features/settings/AGENTS.md`).
- Feature logic goes in `src/features/<name>/` with an `index.ts` public surface; commands and
  listeners stay thin and call into it. Game/feature config (emojis, odds, role IDs) lives in the
  feature folder.
- Log through `this.container.logger` / `client.logger`, not `console` (`pnpm lint` fails on any
  `console.*`, Biome `noConsole`).
- Keep logic that can be tested without Discord in plain functions and cover it with Vitest.
- Add dependencies with `pnpm add` (no hand-edited versions). Keep `pnpm-lock.yaml` committed.

## Economy and games

Payout targets and volatility: `src/features/gamba/AGENTS.md`, `src/features/dice/AGENTS.md`.
Faucets, cashback, ledger reasons and economy log events: `src/features/economy/AGENTS.md`.
Faucets are sized so players can keep playing at small bets. A rule change also updates the
`/help` cards (built from config, but check the prose).

## Safety

- Image commands fetch sources only from the allowlist in `src/features/imaging/urls.ts` (Discord,
  Tenor, Giphy and Klipy media hosts, plus `tenor.com` and `giphy.com` GIF pages, https only,
  every redirect hop checked). Never widen it to arbitrary hosts: that is an SSRF hole.
- AI chat opens web pages (links in a question, the top search results) only through
  `src/features/ai-chat/pages.ts`: public addresses only, checked at connection time and on every
  redirect hop, default ports, size and time bounds. Never call `fetch` on a URL from a message or
  a search result anywhere else, and never loosen `isPublicIp` or `checkPageUrl`: the bot runs next
  to other services on the same host (SSRF).
- Never log Discord errors from log sends: they can carry message text. `src/logger.ts` also strips
  request bodies and interaction tokens from every logged Discord error as a backstop; keep it the
  client logger.
- Fonts and overlay sprite sheets have licence rules (OFL, CC0):
  `src/features/imaging/AGENTS.md`.

## Tests

How to write them, the helpers, property tests and snapshots: `test/AGENTS.md`.
`test/repo-invariants.test.ts` guards this file's promises (env reads, `.env.example`, the Layout,
AGENTS.md/CLAUDE.md pairs and sizes, doc links, named identifiers, migration journal order,
loadable pieces, the test database). When it fails, fix the code or doc it names; do not loosen the test.

## CI/CD and deploys

Merging to `main` publishes the image and deploys it, with no rollback. `main` takes changes
through a pull request with the `check` and `docker` jobs green. Enable the **Server Members
Intent** in the Developer Portal before deploying; the bot cannot log in without it. CI does not
update `docker-compose.yml` or `.env` on the server. The workflows, the deploy key, secrets,
Dependabot, Node upgrades, backups and rollback: [docs/deploy.md](docs/deploy.md).

## Git and secrets

- Commit in logical units: one coherent change per commit, each passing `lint`, `typecheck`,
  `test` and `build`.
- [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, imperative,
  lower case, no trailing period, about 72 characters or fewer; the types and the breaking-change
  form are in `CONTRIBUTING.md`. Explain _why_ in the body when not obvious.
- Work on a branch and open a pull request; do not force-push `main`.
- Do not commit generated output (`dist/`, `node_modules/`) or anything in `.gitignore`.
- This repository is **public**. Never commit tokens, keys, `.env` files, real hosts, usernames or
  IPs, private server or user IDs, or logs containing them. Real values live only in the
  gitignored `.env` (locally and on the server); `.env.example` has empty or safe placeholders,
  and the Docker image has no secrets (`env_file` injects them).
- Never log the token or print the full environment.
- A token committed or pasted anywhere public is compromised: reset it in the Discord Developer
  Portal at once (removing it from git history is not enough).
