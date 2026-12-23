# AGENTS.md

Most folders under `src/` have their own AGENTS.md: read it before changing that folder. Put
feature detail there or in `docs/internals/`, and state each rule once (sizes are tested).

## Project

Tincazz is a Discord bot for server games, coins, images and management, in any number of servers,
with utility commands also usable as a user app. Structure and conventions matter more than speed.

Stack: TypeScript (strict), ESM, Node.js 24+, discord.js on the Sapphire framework, SQLite via
Drizzle, zod, sharp, pnpm, Biome, Vitest with fast-check, Docker + GitHub Actions.

Before proposing a removed or rejected feature, read [docs/decisions.md](docs/decisions.md).

## Commands

`pnpm dev` (tsx watch, loads `.env`), `pnpm build` (to `dist/`), `pnpm start` (compiled bot),
`pnpm check` (lint, typecheck, test, build), `pnpm lint` / `pnpm lint:fix` (Biome: TS, JSON,
Markdown format), `pnpm typecheck` (`src/` and `test/`), `pnpm test` (Vitest;
`pnpm test test/<name>.test.ts`, `pnpm test -t "<name>"`), `pnpm test:changed` (tests affected
since `origin/main`), `pnpm db:generate` (migration from `src/db/schema.ts`).

## Where to change things

- Add a slash command: `src/commands/<category>/<name>.ts` (prefix aliases are `aliases` in its
  constructor options), logic in `src/features/<name>/`, a test in `test/`.
- Add a game: `src/features/<game>/` (`config.ts`, rules, `custom-ids.ts`, cards, one
  transactional settle using `settleStake`), a command and button handler in
  `src/interaction-handlers/` running through `runAnimatedGame`, game-channel gate
  (`gameChannelDenied`), `test/<game>-evaluate.test.ts`, `/help` topic, `docs/games.md`.
- Add an env variable: zod schema in `src/config/env.ts`, `.env.example`, `test/env.test.ts`.
- Show or parse the command prefix: `serverPrefix(guildId)` (`src/features/settings/prefix.ts`),
  never `client.options.defaultPrefix` or a hard-coded `?`: `COMMAND_PREFIX` is only the default,
  and each server can replace it with `/settings prefix set` (resolved by `fetchPrefix` in
  `src/client.ts`). A prefix command's arguments start after `args.commandContext.commandPrefix`.
- Make the bot use a new server permission: `botPermissions` in
  `src/features/install/permissions.ts` (with the setup areas it blocks), the README's "Add it to
  your server" table and invite integer (`test/bot-permissions.test.ts`), and, for a moderation
  tool, `moderation/permissions.ts` under the same name.
- Add a listener or handler: one file in `src/listeners/` or `src/interaction-handlers/`.

Feature areas: read `src/features/<name>/AGENTS.md` for the folder named, and update its guide.

- Gamba or dice odds: `gamba`, `dice`; `docs/games.md`.
- Coin faucet, or a new way to earn or spend: `economy`; `docs/games.md`, `/help coins`.
- Giveaways: `giveaways`; `docs/giveaways.md`.
- Image source, op, effect, template or quote: `imaging`; `docs/effects.md`, `docs/templates.md`,
  `docs/quotes.md`.
- Social action (`/act`): `social`; `docs/social.md`. Help topic: `help`.
- Hall of Fame: `halloffame`; `docs/halloffame.md`. Honeypot: `honeypot`; `docs/honeypot.md`.
- Moderation: `moderation` and `src/commands/admin/AGENTS.md`. Join gate `gate`, ban appeals
  `appeals`, anti-nuke `antinuke`; all in `docs/moderation.md`.
- AI chat (prompt, model, prices, budget): `ai-chat`; `docs/ai-chat.md`.
- Tickets: `tickets`; `docs/tickets.md`.
- Log event or route: `logs`. `/settings` or a new per-server setting: `settings`. Commands usable
  as a user app: `install`.

## Before you finish

1. `pnpm check` passes. CI runs these steps, plus a check that `pnpm db:generate` leaves
   `drizzle/` unchanged.
2. New behavior and bug fixes have tests in `test/`; anything parsing user input has fast-check
   tests; anything moving coins is in `test/fuzz-economy.test.ts`.
3. Docs match the change: the layout below, the README feature list, the `/help` topic, the
   feature's guide in `docs/` (`games.md` for rule changes), `docs/privacy.md` when what is stored
   or sent elsewhere changes, `.env.example`, and `CONTRIBUTING.md` for a changed convention.
4. Commits follow "Git rules".

## Layout

A feature's detail is in its AGENTS.md where it has one.

```
src/
  index.ts        entry point: parse env, create client, size image work to the CPUs, log in,
                  shutdown and process errors (an unhandled rejection is logged; an uncaught
                  exception shuts down and exits 1)
  shutdown.ts     `createShutdown`: runs once, with a timeout, so a stuck stop cannot hang the exit
  healthcheck.ts  Docker HEALTHCHECK entry point (reads the heartbeat file, never starts a bot)
  client.ts       builds the SapphireClient (intents, logger, mention policy, piece path)
  logger.ts       `RedactingLogger`: drops Discord request bodies, masks webhook tokens
  config/env.ts   zod schema for environment variables
  db/             SQLite schema (Drizzle), `openDatabase`, snapshots
  commands/       one file per command, grouped in folders by category
    admin/        staff moderation, /setup, /settings, /role, /antinuke, /giveaway, /tickets
    economy/      /balance, /daily, /collect, /bailout (and `?` forms), /eco, /coins history
    general/      /ping, /help, /remind, /explain (slash only), /ticket (checks at runtime)
    image/        image, effect, avatar template and social commands
    misc/         gamba, coinflip, dice
    stats/        /stats, /leaderboard
  features/       plain feature logic, one folder per feature (not auto-loaded)
    ai-chat/      LLM answers to @-mentions and `/explain`
    antinuke/     anti-nuke tracker, quarantine, alerts
    animation/    shared game frame playback, `runAnimatedGame`
    appeals/      ban appeals
    backup/       the daily `database-backup` job (snapshots into `backups/`, newest 7 kept)
    coinflip/     coinflip challenges and rake
    dice/         2d6 dice game
    duration/     the shared duration parser (`30m`, `7d`; compound `1h30m` for reminders), used
                  by giveaways, moderation and reminders, and `durationText`
    economy/      wallets and ledger (`settleStake`); the only code that changes balances
                  (`features/guilds` `purgeGuild` deletes a departed server's rows)
    gamba/        slot spins, odds and the pot
    gate/         the join gate
    giveaways/    giveaways and drops, verified weighted draws and their runner
    guilds/       data of departed servers, `purgeGuild`
    halloffame/   reaction-triggered Hall of Fame
    health/       the heartbeat file the healthcheck reads (removed as the process starts, touched
                  every 30 s while the gateway is ready)
    help/         the paged `/help` card and topics
    honeypot/     honeypot channel softban, warning card and name rotation
    imaging/      image commands' logic, URL allowlist, avatar templates
    install/      install types, utility lists, handler base class, bot permissions and invite
    logs/         log routes, events and cards
    members/      departed members: hidden from boards, daily reconcile, purge after 30 days
    moderation/   cases, member and channel actions, mod log
    presence/     the bot's rotating status
    reminders/    personal reminders, delivery timer and prune job
    roles/        always-roles, `/role`
    scheduler/    the hourly tick that runs periodic jobs (started from the ready listener)
    settings/     per-guild settings store (command prefix included) and `/settings show`
    setup/        the private `/setup` card and the welcome card
    social/       `/ship` and `/act`
    stats/        read-only profile, recent plays and leaderboard queries, `lb:*` custom IDs, cards
    tickets/      support tickets: panels, actions, transcripts, auto-close
    ui/           shared Components V2 card helpers, `card-sync.ts`, `names.ts`
  preconditions/  `BotInServer.ts`: global, refuses non-utility commands without the bot
  interaction-handlers/  component and modal handlers
  listeners/      Discord and Sapphire event listeners
assets/           `fonts/` (OFL), `petpet/` hand sprites, `effects/` CC0 overlay sheets
drizzle/          generated SQL migrations, committed and shipped in the image
test/             Vitest tests (`test/support/` has shared helpers)
docs/             player, staff and operator guides (`deploy.md`), `privacy.md`, `terms.md`,
                  `decisions.md`, `moderation-live-test.md` (checklist before a moderation
                  rollout), `internals/` (developer detail linked from nested AGENTS.md)
.github/          CI, image publishing, Dependabot, issue forms, PR template, CODEOWNERS
```

Sapphire loads every file under `commands/`, `listeners/`, `interaction-handlers/` and
`preconditions/` automatically (and `arguments/` if added). Do not register pieces by hand. Pieces
export a class extending `Command`, `Listener`, etc. Button state lives in the custom ID (see
`features/gamba/custom-ids.ts`), so handlers must ignore IDs they cannot decode.

## Database

- SQLite through better-sqlite3 and Drizzle. `better-sqlite3` must stay `true` in `allowBuilds` in
  `pnpm-workspace.yaml`, or its native binary is never built.
- Change `src/db/schema.ts`, then run `pnpm db:generate --name <change>` and commit both. CI fails
  when the schema and the migrations drift apart.
- Migrations from `drizzle/` are applied on startup and only move forward, and a push to `main`
  deploys them with no rollback, so keep each one safe to run once. `openDatabase` snapshots an
  existing database into `backups/` before applying pending ones and throws (the bot does not
  start) when it cannot. `test/db-backup.test.ts` upgrades a database from an old release.
- Coin amounts and timestamps (epoch milliseconds, UTC) are integers.
- Every table with a `guild_id` column is added to `guildTables` (`src/features/guilds/purge.ts`),
  so `purgeGuild` deletes it with the rest of a departed server's data
  (`test/guild-cleanup.test.ts` checks this).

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
- **Every command and context menu picks `everywhere` or `serverOnly`** (`features/install`), so
  enabling User Install cannot expose a server command by default; a utility also goes in
  `utilityCommands`. Server components and modals extend `ServerInteractionHandler`. Rules,
  including utility and DM handlers: `src/features/install/AGENTS.md`.
- **Intents** (`src/client.ts`): Guilds, GuildModeration, GuildMessages, GuildMessageReactions,
  AutoModerationExecution, MessageContent and GuildMembers. Request only what a feature needs.
  `MessageContent` (prefix commands) and `GuildMembers` (joins, leaves, member fetches) are
  privileged and must be enabled in the Developer Portal (Bot tab). With Server Members off,
  Discord closes the gateway (4014, disallowed intents) and the bot exits at startup.
- **Partials** (`src/client.ts`): `Partials.Message` lets the delete events include an uncached
  honeypot card so it can be re-posted, and `Partials.GuildMember` lets `guildMemberRemove` fire
  for an uncached member (after a restart, say). Do not remove either.
- **The bot's own deletes and bans**: anything that makes the bot delete a user's message calls
  `markOwnDelete` first, and any ban it sends with `deleteMessageSeconds` above 0 calls
  `markOwnBanPurge(guildId, userId)` first (`moderation/own-deletes.ts`). Bans and kicks by staff
  commands count toward anti-nuke in `writeCheckedMember` (`src/features/antinuke/AGENTS.md`).
- **Roles**: anything that assigns or removes a role needs Manage Roles and the bot's highest role
  above it; see `src/features/roles/AGENTS.md` and, for the join gate role,
  `src/features/gate/AGENTS.md`.

## Conventions

- `CONTRIBUTING.md` is the human-facing summary of these rules. When a convention here changes,
  update it there too.
- Use `.js` extensions in relative imports (NodeNext ESM), and `import type` for type-only imports.
  `pnpm lint` enforces both (`useImportExtensions` with `forceJsExtensions`, `useImportType`).
- Write erasable TypeScript only (`erasableSyntaxOnly`, so `pnpm typecheck` enforces it): no
  parameter properties, `enum` or `namespace`; use plain fields and a `const` object or a union of
  strings. `tsx` and the build would accept them, but Sapphire loads pieces with Node's `import()`,
  which in Vitest reads `.ts` through type stripping (`test/support/resolve-ts.ts`) and rejects
  them, so the piece fails to load.
- `/settings` configures, the top-level moderation commands act. Settings subcommands use
  `set`/`clear` for a single value and `add`/`remove` for a list; the exceptions and the rules for
  a new setting are in `src/features/settings/AGENTS.md`.
- Read configuration only through `parseEnv` in `src/config/env.ts`. Add new variables to the zod
  schema **and** to `.env.example` in the same commit. Do not read `process.env` elsewhere.
- Feature logic goes in `src/features/<name>/` with an `index.ts` public surface; commands and
  listeners stay thin and call into it. Game/feature config (emojis, odds, role IDs) lives in the
  feature folder.
- Log through `this.container.logger` / `client.logger`, not `console` (`pnpm lint` fails on any
  `console.*`, Biome `noConsole`).
- Keep logic that can be tested without Discord in plain functions and cover it with Vitest.
- Add dependencies with `pnpm add` (no hand-edited versions). Keep `pnpm-lock.yaml` committed.

## Economy and games

- Rule changes also update `docs/games.md` and the `/help` cards (built from config, but check the
  prose).
- Payout targets and volatility rules: `src/features/gamba/AGENTS.md`,
  `src/features/dice/AGENTS.md`. Faucets, cashback and new ledger reasons:
  `src/features/economy/AGENTS.md`. Faucets are sized so players can keep playing at small bets.
- A new way to move coins with user impact should consider an economy log event. Logging is
  fire-and-forget after the transaction commits: it must never block or fail the action.

## Safety

- Image commands fetch sources only from the allowlist in `src/features/imaging/urls.ts` (Discord,
  Tenor, Giphy and Klipy media hosts, https only, every redirect hop checked). Never widen it to
  arbitrary hosts: that is an SSRF hole.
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

- New behavior and bug fixes come with tests in `test/`. To test a command end to end, build the
  client with `createClient`, load the stores, emit `Events.MessageCreate` with a stubbed message
  and assert on the replies (see `test/ping.test.ts`). No network or real token is needed.
- Tests use `openDatabase(':memory:')` and assign `container.db`; one that opens many databases
  uses `testDatabase()` (`test/support/db.ts`, a copy of one migrated per file), since migrating
  each time is what timed tests out on a loaded machine.
- Anything that parses user input (bet strings, custom IDs, option strings) also gets fast-check
  property tests (see `test/fuzz-*.test.ts`). Code that moves coins is covered by the model-based
  run in `test/fuzz-economy.test.ts`: extend it for a new way to earn or spend.
- Property tests use a pinned seed. Replay a failure with `FUZZ_SEED=<integer>`, or explore with
  `FUZZ_SEED=random` (as `nightly.yml` does daily).
- `test/repo-invariants.test.ts` guards this file's promises (env reads, `.env.example`, the
  Layout, AGENTS.md/CLAUDE.md pairs and sizes, doc links, migration journal order, loadable
  pieces). When it fails, fix the code or doc it names; do not loosen the test.

## CI/CD and deploys

- `ci.yml`: a `static` job (lint, typecheck, build, migration drift) and the tests in 4 shards,
  gathered by the `check` job; on pull requests `docker` also builds the image. `nightly.yml` runs
  the tests with a random seed.
- `main` takes changes through a pull request with `check` and `docker` green. Keep the `check`
  job's name and list every job that must pass in its `needs`.
- `docker.yml` (pushes to `main` and `v*` tags) runs CI, publishes
  `ghcr.io/cazzwastaken/tincazz` and, for `main`, deploys over SSH (`production` environment).
  Deploys are automatic and do not roll back.
- Enable the **Server Members Intent** in the Developer Portal **before** merging or deploying to
  `main`; the bot cannot log in without it.
- CI does not update `docker-compose.yml` or `.env` on the server: those are manual steps.
- The deploy key is pinned to a forced command, so CI cannot run extra steps over it. Secrets live
  in the `production` environment, never in the repo. Set `VPS_SSH_KEY` from the key file
  (`gh secret set VPS_SSH_KEY --env production < <path>`), never `echo` secrets or enable shell
  tracing in the job. Setup, troubleshooting, backups and rollback: [docs/deploy.md](docs/deploy.md).
- Dependabot opens weekly PRs with conventional prefixes (`chore(deps)`, `ci(deps)`,
  `build(deps)`). Actions are pinned to a commit SHA with its version as a comment; only the
  `publish` job may write packages.
- Node majors are upgraded by hand, only to LTS releases (`.node-version`, `package.json` engines
  and the Dockerfile together). Newer images can drop tools the Dockerfile relies on: `node:25` no
  longer ships corepack, so `corepack enable` fails there.

## Git rules

- Commit in logical units: one coherent change per commit, each passing `lint`, `typecheck`,
  `test` and `build`.
- [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, with types
  `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
  Summary is imperative, lower case, no trailing period, about 72 characters or fewer. Explain
  _why_ in the body when not obvious; mark breaking changes with `!` and a `BREAKING CHANGE:`
  footer.
- Work on a branch and open a pull request; do not force-push `main`.
- Do not commit generated output (`dist/`, `node_modules/`) or anything in `.gitignore`.

## Secrets and security

This repository is **public**. Never commit tokens, keys, `.env` files, real hosts, usernames or
IPs, private server or user IDs, or logs containing them.

- Real values live only in the gitignored `.env` (locally and on the server); `.env.example` has
  empty or safe placeholders. The Docker image has no secrets (`env_file` injects them).
- Never log the token or print the full environment.
- A token committed or pasted anywhere public is compromised: reset it in the Discord Developer
  Portal at once (removing it from git history is not enough).
