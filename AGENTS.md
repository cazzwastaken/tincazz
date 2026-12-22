# AGENTS.md

Guidance for AI coding agents and contributors working in this repository. Most feature folders
have their own AGENTS.md: read it before changing that feature.

## Project

Tincazz is a Discord bot for server games, coins, images and management, in any number of servers,
with its utility commands also usable as a user app. It is expected to grow into a large,
feature-rich bot, so structure and conventions matter more than speed.

Stack: TypeScript (strict), ESM, Node.js 24+, [discord.js](https://discord.js.org) on the
[Sapphire framework](https://www.sapphirejs.dev), SQLite via Drizzle, [zod](https://zod.dev),
sharp for images, pnpm, [Biome](https://biomejs.dev), [Vitest](https://vitest.dev) with
[fast-check](https://fast-check.dev). Docker + GitHub Actions (CI, image to GHCR), Dependabot.

## Commands

| Command                         | Purpose                                                              |
| ------------------------------- | -------------------------------------------------------------------- |
| `pnpm dev`                      | Run with reload (`tsx watch`), loads `.env`                          |
| `pnpm build`                    | Compile `src/` to `dist/`                                            |
| `pnpm start`                    | Run the compiled bot                                                 |
| `pnpm lint`                     | Biome: lint rules (TS, JSON) and a format check (TS, JSON, Markdown) |
| `pnpm lint:fix`                 | Apply Biome's formatting and safe fixes                              |
| `pnpm check`                    | The whole chain: lint, typecheck, test, build (what CI runs)         |
| `pnpm typecheck`                | `tsc --noEmit` over `src/` and `test/`                               |
| `pnpm test`                     | Run Vitest                                                           |
| `pnpm test test/<name>.test.ts` | Run one test file                                                    |
| `pnpm test -t "<name>"`         | Run tests whose name matches                                         |
| `pnpm db:generate`              | Generate a Drizzle migration from `src/db/schema.ts`                 |

## Common pitfalls

- `better-sqlite3` must stay `true` in `allowBuilds` in `pnpm-workspace.yaml`, or its native binary
  is never built.
- Prefix commands need `loadMessageCommandListeners: true` in `src/client.ts`; without it the bot
  runs no command and logs nothing.
- Relative imports use `.js` extensions (NodeNext ESM), and `import type` for type-only imports.
- Erasable TypeScript only: no parameter properties, `enum` or `namespace` (tests reject them even
  though `tsx` and the build accept them).
- Migrations are applied on startup and a push to `main` deploys them with no rollback, so keep each
  one safe to run once.
- Never put secrets, real hosts or private IDs in the repo: it is public.

## Where to change things

- Add a slash command: `src/commands/<category>/<name>.ts` (`registerApplicationCommands` +
  `chatInputRun`, install types and contexts from `everywhere` or `serverOnly`; a utility also goes
  in `utilityCommands`), logic in `src/features/<name>/`, a test in `test/`.
- Add a prefix alias: `aliases` in the command's constructor options.
- Add a game: `src/features/<game>/` (`config.ts`, rules, `custom-ids.ts`, cards, one transactional
  settle using `settleStake`), a command and button handler in `src/interaction-handlers/` running
  through `runAnimatedGame`, game-channel gate (`gameChannelDenied`), `test/<game>-evaluate.test.ts`,
  `/help` topic, `docs/games.md`.
- Change gamba or dice odds: see `src/features/gamba/AGENTS.md` and `src/features/dice/AGENTS.md`.
- Add a coin faucet: see `src/features/economy/AGENTS.md` (config, claim function, ledger reason,
  `test/fuzz-economy.test.ts` op and `expectCooldownsHeld`, help `coins` page).
- Change giveaways (rules, limits, rewards, the runner): see `src/features/giveaways/AGENTS.md`
  and `docs/giveaways.md`.
- Add an image source or op: see `src/features/imaging/AGENTS.md`.
- Add an image effect: one `defineEffect` entry in `src/features/imaging/effect-registry.ts` and
  its implementation (see `src/features/imaging/AGENTS.md`); help, aliases and autocomplete follow.
  Describe it in `docs/effects.md`.
- Add an avatar template or a quote theme: see `src/features/imaging/AGENTS.md` ("Where to change
  things", "Quotes"), with `docs/templates.md` or `docs/quotes.md`.
- Add a social action (`/act`): see `src/features/social/AGENTS.md` and `docs/social.md`.
- Add a help topic: see `src/features/help/AGENTS.md`.
- Add an env variable: zod schema in `src/config/env.ts`, `.env.example`, `test/env.test.ts`.
- Show or parse the command prefix: `serverPrefix(guildId)` (`src/features/settings/prefix.ts`),
  never `client.options.defaultPrefix` or a hard-coded `?`: `COMMAND_PREFIX` is only the default,
  and each server can replace it with `/settings prefix set` (resolved by `fetchPrefix` in
  `src/client.ts`). A prefix command's arguments start after `args.commandContext.commandPrefix`.
- Add a DB column or table: `src/db/schema.ts` (a table with `guild_id` also goes in `guildTables`,
  `src/features/guilds/purge.ts`), then `pnpm db:generate --name <change>`, commit `drizzle/` with it.
- Change Hall of Fame rules: see `src/features/halloffame/AGENTS.md`.
- Change moderation: see `src/features/moderation/AGENTS.md` and `src/commands/admin/AGENTS.md`.
- Change AI chat (prompt, model, prices, budget): see `src/features/ai-chat/AGENTS.md`.
- Change the join gate: see `src/features/gate/AGENTS.md`.
- Change tickets: see `src/features/tickets/AGENTS.md` and `docs/tickets.md`.
- Change the honeypot: see `src/features/honeypot/AGENTS.md` and `docs/honeypot.md`.
- Change ban appeals: see `src/features/appeals/AGENTS.md`.
- Change anti-nuke: see `src/features/antinuke/AGENTS.md`.
- Add a log event: see `src/features/logs/AGENTS.md` (pick the route `logConfig`, `logMod` or
  `logEconomy`; emit after the transaction).
- Make the bot use a new server permission: `botPermissions` in
  `src/features/install/permissions.ts` (with the setup areas it blocks), the README's "Add it to
  your server" table and invite integer (`test/bot-permissions.test.ts`), and, for a moderation
  tool, `moderation/permissions.ts` under the same name.
- Add a listener or handler: one file in `src/listeners/` or `src/interaction-handlers/`
  (auto-loaded); a server component or modal handler extends `ServerInteractionHandler` (a utility
  one is in `utilityHandlers`, one used from a DM in `dmHandlers`).

## Before you finish

1. `pnpm check` (`pnpm lint && pnpm typecheck && pnpm test && pnpm build`) passes. CI runs exactly
   these, plus a check that `pnpm db:generate` leaves `drizzle/` unchanged.
2. `test/repo-invariants.test.ts` (part of `pnpm test`) must pass: see "Tests".
3. New behavior and bug fixes have tests in `test/`; anything parsing user input has fast-check
   tests; anything moving coins is in `test/fuzz-economy.test.ts`.
4. Docs match the change: the layout below, the README feature list, the `/help` topic, the
   feature's guide in `docs/` (`games.md` for rule changes, `effects.md`, `templates.md`, ...),
   `.env.example` for env vars, `CONTRIBUTING.md` when a convention changes.
5. Commits are logical, conventional and each pass the checks (see "Git rules").

## Layout

A line ending in "details: <dir>/AGENTS.md" has a nested AGENTS.md in that folder.

```
src/
  index.ts        entry point: parse env, create client, size the image work to the CPUs
                  (`configureImageWork`), log in, handle shutdown and process errors (an unhandled
                  rejection is logged; an uncaught exception shuts down and exits 1)
  shutdown.ts     `createShutdown`: runs once, with a timeout, so a stuck stop cannot hang the exit
  healthcheck.ts  the Docker HEALTHCHECK entry point (reads the heartbeat file, never starts a bot)
  client.ts       builds the SapphireClient (intents, logger, mention policy, piece path)
  logger.ts       `RedactingLogger`, the client logger: drops Discord request bodies and masks
                  webhook/interaction tokens in every logged value, the framework's own included
  config/env.ts   zod schema for environment variables
  db/             SQLite schema (Drizzle), `openDatabase`, snapshots; details: db/AGENTS.md
  commands/       one file per command, grouped in folders by category
    admin/        staff moderation, /setup, /settings, /role, /antinuke, /giveaway (create, drop,
                  end, cancel, reroll, edit, entrants, remove, info, list), /tickets (ticket
                  panels, types, questions and settings); details: admin/AGENTS.md
    economy/      `/balance` (also `?bal` / `?balance`), `/daily`, `/collect`, `/bailout`, `/eco`,
                  `/coins history`; the "Balance" user context menu mirrors `/balance`
    general/      `?ping` / `/ping`, `?help` / `/help` (paged card, `topic` option / argument),
                  `/remind` / `?remind` (set, list, cancel; `?remind list` only points to the
                  private `/remind list`; the "Remind me" message context menu), `/explain`
                  (AI chat, slash only) and `/ticket` (close, claim, unclaim, add, remove, rename
                  inside a ticket; everyone sees it, it checks at runtime)
    image/        bubble, caption, quote, greentext, gif, avatar, effect (and each effect name as
                  an alias), pipe (effects chained), motivate, meme, petpet, hand, ship, act, and the
                  avatar templates triggered, wanted, jail, rip, watermark (each style an alias)
                  and frame; details: image/AGENTS.md
    misc/         gamba, coinflip, dice commands; details: misc/AGENTS.md
    stats/        `/stats` (also `?stats` / `?rank` / `?profile` and the "Stats" user context
                  menu), `/leaderboard` (also `?leaderboard` / `?lb` / `?top [board]`)
  features/       plain feature logic, one folder per feature (not auto-loaded)
    ai-chat/      LLM answers to @-mentions, `/explain` and answer buttons, per-server
                  instructions, short per-conversation memory, daily budget and optional web
                  search; details: ai-chat/AGENTS.md
    antinuke/     anti-nuke tracker, quarantine, alerts; details: antinuke/AGENTS.md
    animation/    shared game frame playback, `runAnimatedGame`; details: animation/AGENTS.md
    appeals/      ban appeals; details: appeals/AGENTS.md
    backup/       the daily `database-backup` scheduler job (snapshots into `backups/`, newest 7 kept)
    coinflip/     coinflip challenges and rake; details: coinflip/AGENTS.md
    dice/         2d6 dice game; details: dice/AGENTS.md
    duration/     the shared duration parser (`30m`, `12h`, `7d`, `2w`: one number and one unit,
                  no combinations) used by giveaways and moderation, each with its own units
                  and bounds, `durationText` for replies, and the compound form (`1h30m`, one
                  part per unit family, `splitDurationPrefix` for a leading duration) used by
                  reminders
    economy/      wallets and ledger (incl. `settleStake`: bet then payouts); the only code that
                  changes balances (`features/guilds` `purgeGuild` deletes a departed server's
                  wallets and ledger). Faucets: daily (with cashback on yesterday's gambling
                  losses), hourly collect, bailout, chat; details: economy/AGENTS.md
    gamba/        slot spins, odds and the pot; details: gamba/AGENTS.md
    gate/         the join gate; details: gate/AGENTS.md
    giveaways/    button-entry giveaways and first-come drops: requirements, bonus entries,
                  the optional loyalty bonus (time in the server and chat activity),
                  verified weighted draws, rerolls, claim windows, coin prizes and winner roles,
                  scheduled and repeating runs, and the runner that posts, draws and announces
                  each once; details: giveaways/AGENTS.md
    guilds/       data of departed servers, `purgeGuild`; details: guilds/AGENTS.md
    halloffame/   reaction-triggered Hall of Fame; details: halloffame/AGENTS.md
    health/       the heartbeat file the container healthcheck reads (removed as the process
                  starts, touched every 30 s while the gateway is ready), started from the ready
                  listener
    help/         the paged `/help` card and topics; details: help/AGENTS.md
    honeypot/     per-guild honeypot channel softban, its warning card and name rotation;
                  details: honeypot/AGENTS.md
    imaging/      image commands' logic, URL allowlist, avatar templates (`templates/`);
                  details: imaging/AGENTS.md
    install/      install types, utility lists, handler base class, the bot's permission list and
                  invite link (`permissions.ts`); details: install/AGENTS.md
    logs/         log routes, events and cards; details: logs/AGENTS.md
    members/      departed-member tracking: hidden from boards and ranks, a daily reconcile of each
                  server and purge after a 30 day grace period
    moderation/   cases, member and channel actions, mod log; details: moderation/AGENTS.md
    presence/     the bot's rotating status (server count, spins today, command hints), started from
                  the ready listener
    reminders/    personal reminders: the `reminders` store (claim before send, capped per user),
                  the delivery timer started after the timed ban timer (channel or DM, falling back
                  to DM), the daily prune job; details: reminders/AGENTS.md
    roles/        always-roles, `/role`; details: roles/AGENTS.md
    scheduler/    the hourly tick that runs periodic jobs (started from the ready listener)
    settings/     per-guild settings store (the command prefix included: `prefix.ts`,
                  `serverPrefix`) and `/settings show`; details: settings/AGENTS.md
    setup/        the private `/setup` card (missing bot permissions first, a summary at the end)
                  and the welcome card for a newly joined server; details: setup/AGENTS.md
    social/       `/ship` (stable love percentage, couple name, verdict card) and `/act` (hug,
                  slap, bonk...: animated two-avatar GIFs from declarative scenes, counted per
                  server in `social_actions`, `/act stats`); details: social/AGENTS.md
    stats/        read-only profile, recent plays and leaderboard queries, `lb:*` custom IDs, cards
    tickets/      support tickets: `/tickets` panels, ticket types, staff roles, intake forms
                  and settings, `/ticket` actions, private threads or channels, transcripts,
                  auto-close; details: tickets/AGENTS.md
    ui/           shared Components V2 card helpers, `card-sync.ts`, `names.ts` (`markdownName`,
                  `serverName` for a server name in a DM); details: ui/AGENTS.md
  preconditions/  `BotInServer.ts`: global, refuses non-utility commands in a server without the bot
  interaction-handlers/  component and modal handlers; details: interaction-handlers/AGENTS.md
  listeners/      Discord and Sapphire event listeners; details: listeners/AGENTS.md
assets/fonts/     the OFL fonts for every drawn text (captions, quotes, templates, social cards),
                  each with its licence file
assets/petpet/    the classic petpet hand sprite sheet `/petpet` draws, with a README on its source
assets/effects/   the CC0 sprite sheets the Overlay effects (`boom`) play over an image, with a
                  README giving each one's source and licence
drizzle/          generated SQL migrations, committed and shipped in the image
test/             Vitest tests (`test/support/` has shared helpers)
docs/             player and staff guides: `games.md` (rules and payouts), `effects.md` (every
                  image effect), `templates.md` (avatar templates), `quotes.md`, `social.md`,
                  `giveaways.md`, `halloffame.md`, `reminders.md`, `ai-chat.md`, `moderation.md`,
                  `honeypot.md`, `tickets.md`; `moderation-live-test.md` (manual checklist before a
                  moderation rollout) and `deploy.md` (operator guide)
.github/          CI, image publishing, Dependabot, issue forms, PR template and CODEOWNERS
```

Sapphire loads every file under `commands/`, `listeners/`, `interaction-handlers/` and
`preconditions/` automatically (and would do the same for `arguments/` if added). Do not register
pieces by hand. Pieces export a class extending `Command`, `Listener`, etc. Button state lives in the custom
ID (see `features/gamba/custom-ids.ts`), so handlers must ignore IDs they cannot decode.

## Database

- SQLite through better-sqlite3 and Drizzle. Migrations from `drizzle/` are applied on startup.
- Change `src/db/schema.ts`, then run `pnpm db:generate --name <change>` and commit both. CI fails
  when the schema and the migrations drift apart.
- Coin amounts and timestamps (epoch milliseconds, UTC) are integers.
- Every table with a `guild_id` column is added to `guildTables`, so `purgeGuild` deletes it with the
  rest of a departed server's data (`test/guild-cleanup.test.ts` checks this).
- `openDatabase` snapshots an existing database into `backups/` before applying pending migrations
  and throws (the bot does not start) when it cannot. Migrations only move forward, and a push to
  `main` deploys them, so keep each one safe to run once. `test/db-backup.test.ts` upgrades a
  database from an old release.
- Tests use `openDatabase(':memory:')` and assign `container.db`. A test that opens many databases
  (a fuzz run each, or one per test in a large file) uses `testDatabase()` from
  `test/support/db.ts`, a copy of one migrated per file: migrating each time is what timed tests
  out on a loaded machine.
- `better-sqlite3` must stay `true` in `allowBuilds` in `pnpm-workspace.yaml`, or its native binary
  is never built.

## Discord and Sapphire notes

- **Prefix commands need `loadMessageCommandListeners: true`** in `src/client.ts`. Without it the
  bot receives messages but never runs a command, and nothing is logged. Do not remove it. A test
  guards this.
- **Mentions are suppressed by default** (`allowedMentions: { parse: [], repliedUser: false }`).
  A command that must ping someone has to opt in explicitly for that message.
- **Slash commands register globally** (updates can take up to an hour) unless `DEV_GUILD_ID` is
  set, which registers them to that one server and is for development only. Discord applies install
  types and contexts to global commands only. Each command implements
  `registerApplicationCommands` and `chatInputRun`
  (plus `contextMenuRun` for a context menu command).
- **Every command and context menu picks `everywhere` or `serverOnly`** (`features/install`), so
  enabling User Install cannot expose a server command by default. A new utility also goes in
  `utilityCommands`, or the global `BotInServer` precondition refuses it in servers without the bot.
  Utilities must not assume a cached guild or channel (`interaction.guild` can be null while
  `guildId` is set); the image commands' `messageRun` returns early outside a guild.
  `test/install-types.test.ts` and `test/install-guard.test.ts` check the lists and install types.
- **Server components and modals** extend `ServerInteractionHandler` and implement `parseServer`
  (not `parse`), which answers privately in a server without the bot. Only utility handlers skip it,
  and they are listed in `utilityHandlers`. The one other exception is a server feature used from a
  DM, where there is no server (the Appeal button of a ban DM and its form): listed in
  `dmHandlers`, such a handler ignores every interaction that has a `guildId`, reads the server
  from its custom ID, checks the bot is still there (`client.guilds.cache`) and that the presser is
  the user it was sent to, and never relies on `interaction.channel`. `test/install-guard.test.ts`
  checks both lists.
- **Intents** (`src/client.ts`): Guilds, GuildModeration, GuildMessages, GuildMessageReactions,
  AutoModerationExecution, MessageContent and GuildMembers. Request
  only what a feature needs. `MessageContent` (prefix commands) and `GuildMembers` (joins, leaves,
  member fetches) are privileged and must be enabled in the Developer Portal (Bot tab). With
  Server Members off, Discord closes the gateway (4014, disallowed intents) and the bot exits at
  startup. Prefer slash commands for new user-facing features.
- **Moderation** rules (staff authority and hierarchy checks, case reservation, no-retry audit
  reasons, deterministic IDs for automatic actions, timed bans, message log audience) are in
  `src/features/moderation/AGENTS.md`. Cross-cutting parts: anything that makes the bot delete a
  user's message calls `markOwnDelete` first, and any ban the bot sends with `deleteMessageSeconds`
  above 0 calls `markOwnBanPurge(guildId, userId)` first (`own-deletes.ts`); automatic actions use
  deterministic interaction IDs (`expire:<case>`, `escalate:<interaction>`,
  `gate:<user>:<joined at>`) and the same per-user guard as staff actions.
- **Manage Roles** is required for gamba jackpot roles (`?gamba`, `/gamba` and the Spin
  again/Double buttons), `/settings autorole`, always-role assignment, the join gate's Verify
  button, `/role`, `/lock` and `/unlock`, giveaway winner roles (best effort, never blocking a draw)
  and anti-nuke's quarantine. The bot's highest role must sit above every role it assigns or removes. Staff
  need Manage Roles to use `/role` and both Manage Roles and Manage Server to add an always-role.
- **Join gate role**: it can never be an auto-role, always-role or the jackpot role (each side
  refuses the other). Details and its other permissions: `src/features/gate/AGENTS.md`.
- **Anti-nuke counting hooks**: bans and kicks through moderation commands (escalations included)
  count against the staff member in `writeCheckedMember` only when Discord applied the write or
  might have, regardless of whether the case outcome saved; the owner and this bot are never
  counted (including automatic actions). Details: `src/features/antinuke/AGENTS.md`.
- **Honeypot, Hall of Fame and timed bans** permissions and guards: see
  `src/features/honeypot/AGENTS.md`, `src/features/halloffame/AGENTS.md` and
  `src/features/moderation/AGENTS.md`. Hall of Fame needs no new intent.
- **`Partials.Message`** (`src/client.ts`) lets `messageDelete` and `messageDeleteBulk` include an
  uncached honeypot card so it can be re-posted, and **`Partials.GuildMember`** lets
  `guildMemberRemove` fire for a member that was not cached (after a restart, say). Do not remove
  either.
- **Membership screening**: auto-roles wait until a member passes Discord's screening (and the join
  gate's age check). Pending joins persist until role assignment or departure, and the hourly job
  recovers completions missed while offline (`src/features/settings/AGENTS.md`).

## Conventions

- `CONTRIBUTING.md` is the human-facing summary of these rules. When a convention here changes,
  update it there too.
- Use `.js` extensions in relative imports (NodeNext ESM), and `import type` for type-only imports.
  `pnpm lint` enforces both (`useImportExtensions` with `forceJsExtensions`, `useImportType`).
- Write erasable TypeScript only (`erasableSyntaxOnly` in `tsconfig.json`, so `pnpm typecheck`
  enforces it): no parameter properties (`constructor(private x: number)`), no `enum`, no
  `namespace`. Production runs the compiled JavaScript in `dist/` and `pnpm dev` runs through
  `tsx`, so neither needs this; the tests do: Sapphire loads pieces with Node's native `import()`,
  which in Vitest reads the `.ts` sources through Node's type stripping (`test/support/resolve-ts.ts`
  only maps the `.js` import specifiers back to `.ts`), and that rejects such syntax, so a listener
  that imports such a module fails to load. Use plain fields and a `const` object (or a union of
  string literals) instead.
- `/settings` configures, the top-level moderation commands act. Settings subcommands use
  `set`/`clear` for a single value and `add`/`remove` for a list. Deliberate exceptions, each
  changing one value of a feature that is already set up:
  - `halloffame allow`/`disallow` (`halloffame add` would read like `set`) and `halloffame threshold`
  - `games reset`, `logs messages`, `moderation dm`, `gate age` and `import dyno`
  - `aichat set enabled:` and `aichat context enabled:` (on/off switches)
  - `aichat prompt` (a form; submitting it empty clears)
  - `aichat bypass role:` (no role clears, since `aichat set` is the on/off switch)
  - `honeypot rename` (an action on the channel, not a stored value) and `honeypot rotate every:`
    (`off` is the clear)
  - `giveaways block`/`unblock` (`giveaways add` would read like adding a giveaway) and
    `giveaways blocked` (lists the blocklist, so it stays open in an anti-nuke quarantine like
    `show`)

  A new setting gets a line, naming the command that changes it, in a `settingsSections` section
  (`features/settings/cards.ts`), and its problems in that section's `problems` so the overview
  lists them first. Keep `test/settings-card.test.ts`'s maximal configuration under 4000
  characters per section. A line outside the logs section also gets a `groupDetails` entry
  (`features/setup/cards.ts`) for its `/setup` page; `test/setup-cards.test.ts` checks it.
- Read configuration only through `parseEnv` in `src/config/env.ts`. Add new variables to the zod
  schema **and** to `.env.example` in the same commit. Do not read `process.env` elsewhere.
- Feature logic goes in `src/features/<name>/` with an `index.ts` public surface; commands and
  listeners stay thin and call into it. Game/feature config (emojis, odds, role IDs) lives in the
  feature folder.
- Log through `this.container.logger` / `client.logger`, not `console` (`pnpm lint` fails on any
  `console.*`, Biome `noConsole`).
- Keep logic that can be tested without Discord in plain functions and cover it with Vitest.
- Add dependencies with `pnpm add` (no hand-edited versions). Keep `pnpm-lock.yaml` committed.

### Economy and games

Rule changes also update `docs/games.md` and the `/help` cards (built from config, but check the
prose).

- Gamba payouts (`payoutBps` in `src/features/gamba/config.ts`) target a ~99% return before the
  pot, a ~1% house edge. `test/gamba-evaluate.test.ts` enumerates every draw and fails outside
  98.5-99.5%: keep it in range when changing payouts, odds or reels. It also checks that a spin
  loses on average at every bet however big the pot is, through `pot.maxWinPerBet` in `config.ts`:
  adding a pot-paying tier or raising a cap must keep (jackpot cap + sum of the other caps weighted
  by their odds) under the house edge.
- Keep gamba low-volatility. Players went broke within a daily's worth of spins when a third of the
  return sat in rare triples, so most of it now sits in the common pairs (yt pair 2x), and the
  jackpot's real prize is the pot and the role. Do not move return back into rare tiers to make a
  headline multiplier bigger.
- Dice payouts (`returnBps` in `src/features/dice/config.ts`) return 99%;
  `test/dice-evaluate.test.ts` fails outside 98.5-99.5%.
- Coin faucets (economy `config.ts`: daily, cashback, collect, bailout, chat) are sized so players
  can keep playing at small bets. Cashback stays under every game's edge per coin staked
  (`stakeShareBps`; `test/economy-cashback.test.ts` checks it against dice, coinflip and gamba at
  its seed pot): a refund on losses alone pays high-variance betting. A new faucet gets its own
  ledger reason, a claim function in `src/features/economy/` that writes in one transaction, an op
  in `test/fuzz-economy.test.ts` and a cooldown or rate check in `expectCooldownsHeld`.
- A new way to move coins with user impact should consider an economy log event. Logging is
  fire-and-forget after the transaction commits: it must never block or fail the action.

### Logs

- `config` gets Tincazz settings changes and bot-health alerts: a setting the bot cannot carry out
  and an admin has to fix in settings or permissions (an auto-role or always-role it can't give, an
  always-role something keeps removing, a Hall of Fame channel it can't post from). `mod` gets staff
  actions and enforcement, including what the bot does to members on its own (cases, Discord audit
  log and AutoMod events, honeypot softbans, role changes, always-roles given back, message logs).
  Coin events go to `economy`. There is no fallback between routes, and routine success stays quiet
  (a bulk role run logs only when it finishes). Never log Discord errors from log sends: they can
  carry message text. `src/logger.ts` also strips request bodies (a failed plain-text send prints
  its `content`, such as an AI answer) and interaction tokens from every logged Discord error as a
  backstop; keep it the client logger.

### Images

- Image commands fetch sources only from the allowlist in `src/features/imaging/urls.ts` (Discord,
  Tenor, Giphy and Klipy media hosts, https only, every redirect hop checked). Never widen it to
  arbitrary hosts: that is an SSRF hole.
- AI chat opens web pages (links in a question, the top search results) only through
  `src/features/ai-chat/pages.ts`: public addresses only, checked at connection time and on every
  redirect hop, default ports, size and time bounds. Never call `fetch` on a URL from a message or
  a search result anywhere else, and never loosen `isPublicIp` or `checkPageUrl`: the bot runs next
  to other services on the same host (SSRF).
- Overlay sheets in `assets/effects/` must be CC0 (or as free), each listed with its source and
  licence in that folder's README: never a clip lifted from a meme, film or stock site.
- Fonts in `assets/fonts/` must be OFL (or similarly licensed) and committed with their licence
  file. The runtime image needs `fontconfig` and `assets/` (see the Dockerfile) to render captions,
  message screenshots, quotes, templates and social cards; production has no other fonts.

### Tests

- New behavior and bug fixes come with tests in `test/`. To test a command end to end, build the
  client with `createClient`, load the stores, emit `Events.MessageCreate` with a stubbed message
  and assert on the replies (see `test/ping.test.ts`). No network or real token is needed.
- `test/repo-invariants.test.ts` guards this file's own promises: `process.env` read only in the entry
  points, `.env.example` and the zod env schema in step, every `src/features/` folder in the Layout,
  each nested `AGENTS.md` paired with a `CLAUDE.md` of `@AGENTS.md`, doc links that resolve, and only
  loadable pieces in `commands/`, `listeners/`, `interaction-handlers/` and `preconditions/`. When it
  fails, fix the code or doc it names; do not loosen the test.
- Anything that parses user input (bet strings, custom IDs, option strings) also gets fast-check
  property tests next to the example tests (see `test/fuzz-*.test.ts`). Code that moves coins is
  covered by the model-based run in `test/fuzz-economy.test.ts`: extend it when adding a new way to
  earn or spend.

## CI/CD and deploys

- `.github/workflows/ci.yml` runs lint, typecheck, tests, build and the migration drift check. It
  runs on pull requests (which also build the Docker image without pushing) and is reused by the
  publish workflow.
- `.github/workflows/docker.yml` runs on pushes to `main` and `v*` tags: CI first, then it
  publishes `ghcr.io/cazzwastaken/tincazz`. For pushes to `main` a `deploy` job (in the
  `production` GitHub environment) SSHes into the VPS to pull the image and restart the bot.
- Do not merge a PR with failing checks. Deploys are automatic and do not roll back.
- Enable the **Server Members Intent** in the Developer Portal **before** merging or deploying to
  `main`; the bot cannot log in without it.
- CI does not update `docker-compose.yml` or `.env` on the server: those are manual steps.
- The deploy key is pinned to a forced command, so CI cannot run extra steps over it. Secrets live
  in the `production` environment, never in the repo. Set `VPS_SSH_KEY` from the key file
  (`gh secret set VPS_SSH_KEY --env production < <path>`), never `echo` secrets or enable shell
  tracing in the job. Setup, troubleshooting a failed deploy job, backups and rollback are in
  [docs/deploy.md](docs/deploy.md).
- Dependabot opens weekly PRs for npm, GitHub Actions and the Docker base image, using
  conventional prefixes (`chore(deps)`, `ci(deps)`, `build(deps)`). Actions are pinned to a commit
  SHA with its version as a comment (Dependabot updates both); only the `publish` job may write
  packages.
- Node major versions are ignored by Dependabot and upgraded by hand, only to LTS releases (update
  `.node-version`, `package.json` engines and the Dockerfile together). Newer images can drop tools
  the Dockerfile relies on: `node:25` no longer ships corepack, so `corepack enable` fails there.

## Git rules

- Make **all changes in logical commits**: one coherent change per commit, never a single dump of
  unrelated work. Each commit should leave `lint`, `typecheck`, `test` and `build` passing.
- Follow [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`.
  - Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`,
    `revert`.
  - Summary is imperative, lower case, no trailing period, about 72 characters or fewer
    (`feat(moderation): add timeout command`).
  - Use the body to explain _why_ when it is not obvious. Mark breaking changes with `!` and a
    `BREAKING CHANGE:` footer.
- Work on a branch and open a pull request for anything non-trivial; do not force-push `main`.
- Do not commit generated output (`dist/`, `node_modules/`) or anything listed in `.gitignore`.

## Secrets and security

This repository is **public**. Never commit tokens, keys, `.env` files, real hosts, usernames or IPs,
server/user IDs that are meant to stay private, or logs containing them.

- Real values live only in `.env` (gitignored) locally and in the `.env` file on the server.
  `.env.example` documents the variables with empty or safe placeholder values.
- The Docker image contains no secrets; they are injected at runtime through `env_file`.
- Never log the token or print the full environment.
- If a token is ever committed or pasted anywhere public, treat it as compromised: reset it in the
  Discord Developer Portal immediately (removing it from git history is not enough).
