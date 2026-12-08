# AGENTS.md

Guidance for AI coding agents and contributors working in this repository.

## Project

Tincazz is a Discord bot for server games, coins, images and management, in any number of servers,
with its utility commands also usable as a user app. It is expected to grow into a large,
feature-rich bot, so structure and conventions matter more than speed.

Stack: TypeScript (strict), ESM, Node.js 24+, [discord.js](https://discord.js.org) on the
[Sapphire framework](https://www.sapphirejs.dev), SQLite via Drizzle, [zod](https://zod.dev),
sharp for images, pnpm, [Biome](https://biomejs.dev), [Vitest](https://vitest.dev) with
[fast-check](https://fast-check.dev). Docker + GitHub Actions (CI, image to GHCR), Dependabot.

## Commands

| Command            | Purpose                                                         |
| ------------------ | --------------------------------------------------------------- |
| `pnpm dev`         | Run with reload (`tsx watch`), loads `.env`                     |
| `pnpm build`       | Compile `src/` to `dist/`                                       |
| `pnpm start`       | Run the compiled bot                                            |
| `pnpm lint`        | Biome lint + format check, TS and Markdown (`lint:fix` applies) |
| `pnpm typecheck`   | `tsc --noEmit` over `src/` and `test/`                          |
| `pnpm test`        | Run Vitest                                                      |
| `pnpm db:generate` | Generate a Drizzle migration from `src/db/schema.ts`            |

## Where to change things

| Task                       | Touch                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a slash command        | `src/commands/<category>/<name>.ts` (`registerApplicationCommands` + `chatInputRun`, install types and contexts from `everywhere` or `serverOnly`; a utility also goes in `utilityCommands`), logic in `src/features/<name>/`, a test in `test/`                                                                                                                                                                       |
| Add a prefix alias         | `aliases` in the command's constructor options                                                                                                                                                                                                                                                                                                                                                                         |
| Add a game                 | `src/features/<game>/` (`config.ts`, rules, `custom-ids.ts`, cards, one transactional settle using `settleStake`), a command and button handler in `src/interaction-handlers/` running through `runAnimatedGame`, game-channel gate (`gameChannelDenied`), `test/<game>-evaluate.test.ts`, `/help` topic, `docs/games.md`                                                                                              |
| Change gamba or dice odds  | `src/features/gamba/config.ts` / `src/features/dice/config.ts`, then the `*-evaluate` tests, `docs/games.md`, the help cards                                                                                                                                                                                                                                                                                           |
| Add a coin faucet          | `src/features/economy/` (config, claim function, ledger reason), `test/fuzz-economy.test.ts` (op and `expectCooldownsHeld`), help `coins` page                                                                                                                                                                                                                                                                         |
| Add an image source or op  | `src/features/imaging/` (`source.ts`, `render.ts`, `frames.ts`...), keep `urls.ts` allowlist intact, `test/imaging-*.test.ts` and `fuzz-imaging-*.test.ts`                                                                                                                                                                                                                                                             |
| Add a help topic           | `src/features/help/topics.ts` (page, `topicInfo`, aliases), page in `cards.ts`, `test/help.test.ts` and `fuzz-help.test.ts`                                                                                                                                                                                                                                                                                            |
| Add an env variable        | zod schema in `src/config/env.ts`, `.env.example`, `test/env.test.ts`                                                                                                                                                                                                                                                                                                                                                  |
| Add a DB column or table   | `src/db/schema.ts` (a table with `guild_id` also goes in `guildTables`, `src/features/guilds/purge.ts`), then `pnpm db:generate --name <change>`, commit `drizzle/` with it                                                                                                                                                                                                                                            |
| Change Hall of Fame rules  | `src/features/halloffame/`: `config.ts` (limits, tiers, timings), `eligibility.ts` (guards and `guardNotes`, repeated by the intro card, `/help` and the docs), `cards.ts` for the card, `settings.ts` for `/settings halloffame`, then `test/*halloffame*.test.ts`, the `/help` page, `docs/halloffame.md`                                                                                                            |
| Add a poll option or limit | `src/features/poll/config.ts` (limits, emoji), `args.ts` for parsing, `cards.ts`/`bars.ts` for the card, then `test/poll-*.test.ts`, the `/help` page, `docs/polls.md`                                                                                                                                                                                                                                                 |
| Change moderation          | `src/features/moderation/` (reserve the case before any Discord write, never replay an uncertain one), the top-level moderation commands and their `?` equivalents, `test/moderation-*.test.ts`, `docs/moderation.md`                                                                                                                                                                                                  |
| Change the join gate       | `src/features/gate/`: `config.ts` (limits, burst window, DM cap, `gateRoleForbiddenPermissions`, the stricter role mask), `checks.ts` (role, channel overwrite and channel rules, `gateRoleTaken` for the features that refuse its role), `verify.ts` (the button), `kick.ts` (age kicks), `settings.ts` for `/settings gate`, then `test/gate-*.test.ts`, the `/help` moderation page, `docs/moderation.md#join-gate` |
| Change ban appeals         | `src/features/appeals/`: `config.ts` (text limits), `checks.ts` (who may appeal which ban, the channel rule, `plainText`), `store.ts`, `cards.ts`, `submit.ts` (the DM side), `decide.ts` (Accept and Deny), `settings.ts` for `/settings appeals`; the DM handlers are in `dmHandlers`; then `test/appeals-*.test.ts`, the `/help` page, `docs/moderation.md#ban-appeals`                                             |
| Change anti-nuke           | `src/features/antinuke/`: `config.ts` (limits, the permissions it removes, the no-retry audit prefix), `tracker.ts` (what counts, the window), `respond.ts` (quarantine, alert), `restore.ts`, `health.ts` (`status` and `/settings show`), `commands.ts` for `/antinuke`; then `test/antinuke-*.test.ts`, the `/help` page, `docs/moderation.md`                                                                      |
| Add a log event            | pick the route (`logConfig`, `logMod` or `logEconomy`), event type in `src/features/logs/events.ts`, card in `cards.ts`, emit after the transaction                                                                                                                                                                                                                                                                    |
| Add a listener or handler  | one file in `src/listeners/` or `src/interaction-handlers/` (auto-loaded); a server component or modal handler extends `ServerInteractionHandler` (a utility one is in `utilityHandlers`, one used from a DM in `dmHandlers`)                                                                                                                                                                                          |

## Before you finish

1. `pnpm lint && pnpm typecheck && pnpm test && pnpm build` all pass. CI runs exactly these, plus a
   check that `pnpm db:generate` leaves `drizzle/` unchanged.
2. New behavior and bug fixes have tests in `test/`; anything parsing user input has fast-check
   tests; anything moving coins is in `test/fuzz-economy.test.ts`.
3. Docs match the change: the layout below, the README feature list, the `/help` topic,
   `docs/games.md` for rule changes, `.env.example` for env vars, `CONTRIBUTING.md` when a
   convention changes.
4. Commits are logical, conventional and each pass the checks (see "Git rules").

## Layout

```
src/
  index.ts        entry point: parse env, create client, log in, handle shutdown
  client.ts       builds the SapphireClient (intents, logger, mention policy, piece path)
  config/env.ts   zod schema for environment variables
  db/             SQLite schema (Drizzle) and `openDatabase`, exposed as `container.db`
  commands/       one file per command, grouped in folders by category
    admin/        top-level staff moderation commands (`/warn`, `/kick`, `/ban`, `/timeout`,
                  `/case`, `/history`, `/purge`, `/slowmode`, `/lock` and their counterparts), each
                  with a `?` prefix equivalent and private case/history replies; the "Mod history"
                  user context menu mirrors `/history` (`?case` and `?history` DM their cards);
                  `/setup` (private guided setup for Manage Server: log destinations, message logging,
                  then optional settings and the commands that configure them);
                  `/settings` (config, mod and economy log channels, message logging, moderation DMs, warning escalation rules, ban appeals (`appeals set|clear`), join auto-roles, always-roles, the gamba jackpot role, game channels, the honeypot channel,
                  the join gate (`gate set|age|clear`, also Manage Roles) and the Hall of Fame channel, threshold and exempt channels; Manage Server);
                  `/role` (Manage Roles; add or remove roles for one member or in bulk); `/antinuke` (server owner or highest-role administrators,
                  hidden behind Administrator); `/giveaway create` (server-level and channel Manage Messages)
                  and `/giveaway cancel` (same staff checks), plus `/giveaway list`
    economy/      `/balance` (also `?bal` / `?balance`), `/daily`, `/collect`, `/bailout`, `/eco`
                  The "Balance" user context menu mirrors `/balance`
    general/      `?ping` / `/ping`, `?help` / `/help` (paged card, `topic` option / argument)
    image/        `?bubble` / `/bubble` (also the "Bubble message" message context menu) and
                  `?caption` / `/caption` (also the "Caption message" context menu, which asks for
                  the text in a modal); `?quote` / `/quote` (also the "Quote message" context menu)
                  turns a real message's text into a mock inspirational quote GIF (never free
                  text); `?greentext` / `?gt` / `/greentext` (also "Greentext message") puts
                  text next to an image or avatar in an anonymous imageboard GIF; `?gif` / `/gif`
                  (also the "Convert to GIF" message context menu) converts an image to a GIF; `?avatar` / `?av` / `/avatar`
                  (also the "Avatar" user context menu) sends a user's avatar as a GIF.
                  All image processing is in `features/imaging/`
    misc/         games: `?gamba` / `/gamba`, `?coinflip` / `/coinflip` (aliases `?cf`, `?flip`),
                  `?dice` / `/dice` (alias `?roll`); the "Coinflip challenge"
                  user context menu sends a default-bet challenge; also `?poll` / `/poll` (not a game: no coins,
                  no `gameChannelDenied`)
    stats/        `/stats` (also the "Stats" user context menu), `/leaderboard`
  features/       plain feature logic, one folder per feature (not auto-loaded)
    antinuke/     owner-and-highest-role-admin anti-nuke: settings, trusted IDs and quarantines (`store.ts`), the
                  per-executor sliding window over raw audit entries and applied or unconfirmed
                  top-level moderation bans and kicks (`tracker.ts`, `detect.ts`; in memory, deduped by ID), the
                  quarantine and alert (`respond.ts`, trusted actors only alert; roles saved before
                  removal, never retried), `restore.ts`,
                  `health.ts` (whether protection works), the alert text (`report.ts`) and `/antinuke`
                  (`commands.ts`)
    animation/    shared frame playback: per-channel frame budget, per-card update lock, display
                  adapters for slash, button and prefix, the `GameSurface` interaction/prefix pair and
                  `runAnimatedGame` (settle, error text, show, and a lock for existing card updates) used by every game
    coinflip/     rake, flips, `cf:*` custom IDs, transactional settlement, and challenge cards
                  persisted until closed so their original expiry survives restarts; result
                  cards have a single-use Rematch button
    dice/         2d6 calls and payouts (tuned to a 99% return), the edge into the pot, the
                  single-transaction settle, `dc:*` custom IDs (Roll again, Double, Change call), the prefix
                  parser, cards, frames and the sharp-drawn dice pictures (`render.ts`, glyph fallback)
    duration/     the shared duration parser (`30m`, `12h`, `7d`, `2w`: one number and one unit,
                  no combinations) used by polls, giveaways and moderation, each with its own units
                  and bounds, and `durationText` for replies
    economy/      wallets and ledger (incl. `settleStake`: bet then payouts); the only code that changes balances (`features/guilds` `purgeGuild` deletes a departed server's wallets and ledger). Faucets: daily (with
                  cashback on yesterday's gambling losses), hourly collect, bailout, chat
    gamba/        spin logic, odds and payouts (tuned to a ~1% house edge), the pot, bet parsing,
                  the reel emojis (application emojis found by name at startup, Unicode fallback),
                  result cards and the shared `spin()` flow used by commands and buttons (every spin is a
                  wager, default 1, settled before the result is shown, with no animation). Button presses
                  update their card in place, with no lock, so one card can accept overlapping spins
    poll/         reaction polls: argument parsing, bar and card rendering, the vote store (one vote
                  per person, three open polls per host), the runner (debounced edits, expiry,
                  recounts, restart recovery), `poll:close:*` custom IDs and `createPoll`, which
                  posts and seeds a poll and frees the slot when that fails
    giveaways/    guild-scoped reaction giveaways, live entry counts, durable draw and result edits
    halloffame/   reaction-triggered Hall of Fame: config (threshold 2-50, caps, tiers, timings), the
                  store (settings, exempt channels and one entry per source message: a claim made
                  before sending, the posted card, a tombstone when staff delete it, the peak count,
                  and `uploaded_images` for tracking which images the card displays),
                  pure eligibility (the guards and their `guardNotes`), distinct-people scoring,
                  content and quoting helpers, the blocked-channel reasons for the config log (`blocked.ts`), the card and intro renderers (`cards.ts`, images
                  re-uploaded), the `HallDiscord` port and its discord.js implementation (REST
                  fetches, downloads), the debounce, queue and per-message lock (`queue.ts`), the
                  runner (induct, sync edits and peak, drop posts of deleted originals, adopt or
                  release claims abandoned mid-post) and the `/settings halloffame` handlers
                  (`settings.ts`, kept out of `commands/` so Sapphire does not load them) and the `hx:*` custom IDs
                  of the multi-channel exempt select
    guilds/       data of departed servers: marks (`departed_guilds`), the daily cleanup job (30 day
                  grace; the job marks nothing while it can see none of the servers with data, or when too many
                  are missing at once; asks Discord over REST before purging), `guildTables` and `purgeGuild`
    help/         the paged help card (home, games, images, coins, gamba, coinflip and dice, giveaways, polls, Hall of Fame), the
                  topic menu and aliases, built from the economy and wager config so it cannot
                  drift; `hp:*` custom IDs
    moderation/   numbered cases (`cases.ts`), member and channel actions with their authority and
                  hierarchy checks (the member commands are split into `member-parse.ts` for options,
                  `member-actions.ts`, one table entry per action, `member-write.ts` for the case and
                  its outcome, `member-notify.ts` for DMs (on by default, with the reason; notes never DM),
                  `case-views.ts` for `case` and `history`, `settings.ts` for `/settings moderation dm`), channel lock state, the purge prompt
                  (`purge-requests.ts`: held in memory for 2 minutes, confirmed by the same moderator,
                  permissions checked again, one bulk delete keyed on the command's interaction ID),
                  `custom-ids.ts` (`mp:*` purge buttons, `mh:*` history pages, stateless and re-authorized on each press), the no-retry REST wrapper for case writes
                  (`rest.ts`), the shared Discord error classifier (`discord-errors.ts`), startup
                  recovery of cases left pending by a restart (`recovery.ts`, run first in `ready.ts`),
                  timed bans (`temp-bans.ts`: the `moderation_temp_bans` store and forgetting a ban
                  changed by someone else; `temp-ban-timer.ts`: its own timer, started after recovery,
                  that lifts due bans through an `expire:<ban case>` unban case), warning escalation
                  (`escalation-rules.ts`: the rules store, parsing and skip reasons;
                  `escalation-settings.ts`: `/settings escalation`; `escalation.ts`: applies a rule
                  right after a warning, under the same guard, through `writeCheckedMember`, the write
                  path of the member commands, as an `escalate:<warning interaction>` case), the per-user guard
                  shared by staff actions, the timer and escalation (`member-locks.ts`), and the mod log signals: message edits and deletes, the audience
                  guard, the rate budget (AutoMod cards are admitted at once and sent after collecting)
                  and Discord audit log and AutoMod events.
                  `/settings import dyno` previews or stores supported legacy Dyno cases as
                  history only. Imported cases follow current read access to the original channel
                  and never count as active warnings or participate in appeals.
    appeals/      ban appeals: the appeals channel (a `guild_settings` column) and one appeal per ban
                  case (`moderation_appeals`: claimed before its card is posted, the first decision
                  wins), `ap:*` custom IDs, who may appeal which ban (the target, of an applied or
                  unconfirmed ban no later unban lifted), the Appeal button every ban DM carries
                  while appeals are on, the DM side (`submit.ts`), Accept (an unban case under
                  `appeal:<ban case>`) and Deny (`decide.ts`), and the `/settings appeals` handlers
                  (`settings.ts`, kept out of `commands/`)
    gate/         the join gate: settings in `guild_settings` columns (`store.ts`), role and channel
                  checks, the Verify panel (kept posted with `ui/card-sync.ts`), the stateless
                  `gate:verify` button logic, account age, the age kick on join (automatic
                  `gate:<user>:<joined at>` cases, one at a time per server, a DM cap and a burst
                  summary card) and the `/settings gate` handlers (`settings.ts`, kept out of
                  `index.ts` and `commands/`)
    honeypot/     per-guild honeypot channel: the softban trigger with its in-memory guard (and the
                  moderation per-member guard), the warning card sync (debounced, re-posted when
                  deleted), the store and copy
    imaging/      `/bubble`, `/caption`, `/quote` and `/gif` logic: the URL allowlist (`urls.ts`), the capped
                  downloader with redirect checks, source picking (attachment, link, reply, message
                  link, avatar, sticker), message-link parsing, decode, bubble and caption
                  rendering with sharp, the Discord-style message screenshot (`message.ts`), the
                  quote card (`quote.ts`: greyscale avatar, fancy text, attribution), GIF
                  encoding with a size ladder, the job queue (timeout, concurrency, per-user lock),
                  prefix argument parsing, text sanitising, the `cap:*` caption modal custom IDs,
                  pending caption snapshots (`pending-captions.ts`: the "Caption message" target
                  where the bot has no cached guild or cannot see the channel, per user and message,
                  15 minutes, 5 per user, 500 at most, lost on restart) and the Discord adapters
    install/      `everywhere` and `serverOnly` (install types and contexts), `utilityCommands`,
                  `utilityHandlers`, `dmHandlers`, `botMissing` and the `ServerInteractionHandler`
                  base class
    logs/         log channels (`config`, `mod`, `economy`; may share one): event types and cards,
                  fire-and-forget `sendLog`, economy events
                  (admin adjustments, jackpots and member events)
    members/      departed-member tracking: hidden from boards and ranks, a daily reconcile of each
                  server and purge after a 30 day grace period
    presence/     the bot's rotating status (server count, spins today, command hints), started from
                  the ready listener
    roles/        always-role store and role permission checks, enforcement for humans who passed
                  screening, restore limit, per-server bulk runner and hourly repair job.
                  `commands.ts` handles `/role` and `/settings alwaysrole`
    scheduler/    the hourly tick that runs periodic jobs (started from the ready listener)
    settings/     per-guild settings store: log channels, auto-roles, game channels (unrestricted
                  by default; once restricted, an empty list pauses games until an admin allows
                  a channel or resets the restriction; `gameChannelDenied` gates game commands
                  and buttons), their cards and role assignment, and `/settings show`: `view.ts`
                  builds the view, `cards.ts` holds the section registry (overview with problems
                  first, then Logs, Moderation, Protection, Members and roles, Games and
                  community, each line naming its command) and `st:section` is the menu's ID
    setup/        the private `/setup` card: `su:1:*` controls bind drafts to the original
                  command and its caller, and each press rechecks Manage Server. Both setup and
                  `/settings` use `settings/log-settings.ts` to apply log destinations and
                  message logging. Optional pages read the same settings view and hand off to
                  existing commands (including restricted `/antinuke`); opening and navigation never write.
    stats/        read-only profile, recent plays and leaderboard queries, `lb:*` custom IDs, cards
    ui/           shared Components V2 card helpers; `card-sync.ts` keeps a card posted in one
                  channel per guild (edit, re-post on delete or purge, startup check), used by the
                  honeypot card and the join gate panel
  preconditions/  `BotInServer.ts`: global, refuses non-utility commands in a server without the bot
  interaction-handlers/  one file per component or modal handler (gamba, coinflip, dice and help
                  buttons and menu, the dice Change call menu, leaderboard paging and category select, the caption modal,
                  the poll Close poll button, the Hall of Fame exempt channel select, the
                  `/setup` controls, the `/settings show` section menu, the purge Confirm/Cancel buttons, the `/history`
                  Older/Newer buttons, the join gate Verify button, the ban appeal button and
                  form used from a DM (`appeal-open.ts`, `appeal-form.ts`, in `dmHandlers`) and the
                  appeal card's Accept and Deny buttons and Deny form)
  listeners/      one file per Discord/Sapphire event listener (moderation signals (`mod-*.ts`; `mod-temp-ban-events.ts`
                  reads raw audit log events to forget timed bans changed by hand), member join, leave, screening and always-role restoration,
                  channel and role delete cleanup, chat rewards, the honeypot trigger and card re-post
                  after a single or bulk delete (`honeypot.ts`, `honeypot-card-delete.ts`,
                  `honeypot-card-bulk-delete.ts`), the join gate panel re-post (`gate-panel-delete.ts`,
                  `gate-panel-bulk-delete.ts`; the member join listener runs the age kick first), ready, server departure and return (`guild-leave.ts`,
                  `guild-return.ts`), a generic ephemeral reply
                  when a command or handler throws, giveaway reaction refreshes and deletion handling, poll votes from raw reaction and
                  delete events (`poll-events.ts`), Hall of Fame reactions, edits and deletes from raw
                  events (`halloffame-events.ts`),
                  and replies when a precondition denies a command, such as a cooldown)
assets/fonts/     the OFL fonts used for image captions and quotes, each with its licence file
drizzle/          generated SQL migrations, committed and shipped in the image
test/             Vitest tests (`test/support/` has shared helpers)
docs/             `games.md` (player-facing rules), `giveaways.md`, `polls.md`, `halloffame.md`, `moderation.md` and
                  `deploy.md` (operator guide)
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
- Tests use `openDatabase(':memory:')` and assign `container.db`.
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
- **Moderation** checks the staff member's permission and role hierarchy separately from the bot's
  (permissions table in `docs/moderation.md`). Each moderation command defaults to its own staff permission
  for visibility only; the runtime checks stay. Message edit and delete logs are off until
  `/settings logs messages` turns them on, and must never widen who can read the source
  (`message-audience.ts` reuses the Hall of Fame guard: `audienceCovers` with `channelAccess`, the
  source needing View Channel and Read Message History, the mod log channel View Channel;
  `test/moderation-audience.test.ts` checks it against discord.js' permission math). Audit log events need View Audit Log; AutoMod events need Manage Server.
  Requests carrying a case audit reason are never retried (`moderation/rest.ts`). Automatic
  actions (timed ban expiry `expire:<case>`, warning escalation `escalate:<interaction>`, join
  gate kicks `gate:<user>:<joined at>`) use
  deterministic interaction IDs so the case table's unique index stops a second run, and check
  permissions as staff would; warning escalation requires the warning moderator and the bot to pass
  the escalated action's checks. Anything that
  makes the bot delete a user's message calls `markOwnDelete` first, and any ban the bot sends with
  `deleteMessageSeconds` above 0 calls `markOwnBanPurge(guildId, userId)` first (`own-deletes.ts`).
  Both the single and the bulk delete log handlers skip marked messages. A destructive staff action
  asks for a button press first (see the purge prompt); the case stays keyed on the command's
  interaction ID, so a repeated press finds it and never writes again. Automatic actions use
  deterministic interaction IDs (`expire:<ban case>` for the end of a timed ban, actor the bot) and
  take the same per-user guard as the slash forms (`member-locks.ts`). The timed ban timer is not the hourly
  scheduler: it sleeps until the next expiry (at most an hour) and every change to
  `moderation_temp_bans` re-arms it (`rearmTempBans`). It never replays a refused or unconfirmed
  unban; it leaves those to staff through the mod log. `test/moderation-temp-bans.test.ts` covers it
  with fake timers.
- **Manage Roles** is required for gamba jackpot roles (`?gamba`, `/gamba` and the Spin
  again/Double buttons), `/settings autorole`, always-role assignment, the join gate's Verify
  button and `/role`. The bot's
  highest role must sit above every role it assigns or removes. Staff need Manage Roles to use
  `/role` and both Manage Roles and Manage Server to add an always-role.
- **Join gate**: View Channel and Send Messages in the panel's channel, Manage Roles for the role,
  Kick Members for the age kick. Its role can never be an auto-role, always-role or the jackpot role
  (each side refuses the other), and `/settings gate` needs Manage Server and Manage Roles. Channel
  permissions stay the admin's job. Successful verifications are not logged; age kicks are automatic
  cases, the first few per minute with a card and the rest in one `gate_kicks` summary.
- Timed bans: a refused ban read (no Ban Members) is not retried every 5 minutes: the timer asks
  nothing while the permission is missing, retries hourly and posts one `temp_ban_blocked` card per
  episode (`blocked_at`). A ban Tincazz took over and older rows with unknown provenance need an
  exact reason match and a clear audit check. Without one, Tincazz keeps the ban with a
  `temp_ban_kept` (`why: 'unverifiable'`) card, even when the reason matches. For bans Tincazz sent,
  raw audit entries are ordered against the Discord write, not the case reservation before the DM.
  A failing row never delays the others.
- **Ban Members** is required for the honeypot (`/settings honeypot`), together with View
  Channel, Send Messages and Manage Messages in the honeypot channel. It softbans with `deleteMessageSeconds: 3600` and cannot ban
  members whose highest role is at or above the bot's.
- **Anti-nuke** (`/antinuke`, server owner or an administrator holding the guild's highest role,
  checked at run time after fresh guild and member fetches)
  needs View Audit Log to count bans, kicks, prunes, channel deletes and role deletes outside
  Tincazz (`GuildAuditLogEntryCreate`, already received through GuildModeration) and Manage Roles
  to quarantine. It counts raw audit entries in its own listener, never through the mod log budget,
  at each entry's own time and once per entry ID (one operation per prune, not per member). Bans and
  kicks through moderation commands (escalations included) count against the staff member in `writeCheckedMember`
  only when Discord applied the write or might have, regardless of whether the case outcome saved.
  The owner and this bot are never counted (including automatic actions). Trusted users and bots
  still count and alert, but their current trust or ownership is checked before quarantine and
  between role removals. The default 5 actions in 60 seconds can quarantine a non-owner admin
  responding to a raid. Quarantine saves the roles before removing them, one request each with the
  `Tincazz anti-nuke` audit prefix, which `moderation/rest.ts` never retries.
  It removes the same `dangerousPermissions` auto-roles and always-roles refuse, and both also skip
  a member's held-back roles, so nothing hands a quarantined role straight back. Keep
  `test/antinuke-*.test.ts` passing, including the false-positive cases.
- **Polls** need View Channel, Send Messages, Add Reactions and Read Message History in the
  channel; Manage Messages is optional and only lets the bot remove a voter's old reaction when they
  switch (without it the latest vote still wins). Votes come from raw gateway events
  (`poll-events.ts`), so they work for uncached messages.
- **Hall of Fame** needs View Channel, Send Messages, Attach Files and Read Message History in the
  hall channel (`/settings halloffame set` checks all four and `/settings show` warns; the history
  permission is for finding an abandoned card again after a crash) and View Channel and Read
  Message History in every channel it inducts from (otherwise the channel is skipped and
  remembered as unreadable for 10 minutes). Reactions, edits and deletes come from raw gateway
  events (`halloffame-events.ts`), so uncached messages work, and the message and its reactors are
  fetched over REST. It needs no new intent: Guilds, GuildMessages and GuildMessageReactions are
  already on. Messages from bots, apps and webhooks (including this bot's own polls, giveaways and
  cards) are never inducted and bot reactions never count: `onReactionAdd` drops reactions whose
  `messageAuthorId` is a known bot (`HallDiscord.isKnownBotUser`, cached users only, best effort, plus the
  authors a fetch already showed to be bots), and the fetched message stays the source of truth
  (`bot`, `webhook` and the message type in `eligibility.ts`, set up in `fetchMessage`). Keep
  `test/halloffame-bots.test.ts` passing when touching any of it. The guards (audience, NSFW to non-NSFW, private threads) live in `eligibility.ts` and
  are explained to users from `guardNotes`. The audience guard compares who can view each channel
  (roles, `@everyone` included, and members with an allow overwrite, from `channelAccess` in
  `discord.ts`, using the parent's overwrites for a thread): a message is posted only when everyone
  who sees the hall could already see the source, every custom role or member whose View Channel
  the source denies by overwrite is denied on the hall too (role denies combine per member in Discord,
  so judging roles one at a time misses them), and the hall allows no role by overwrite that the
  source does not when the source denies a role. A member the hall allows by name is covered only
  while `@everyone` can see the source and it denies neither that member nor any role. Unknown
  audiences or overwrites fail closed. It is conservative, not a guarantee: exempt channels are the
  hard block for private channels. Known exceptions, documented for staff to exempt: it reads View
  Channel only, so channels whose history is restricted by a Read Message History deny and the text
  chat of voice or stage channels (where Connect may be needed) are not understood.
  `test/halloffame-permissions.test.ts` checks it against discord.js' own permission math.
- **`Partials.Message`** (`src/client.ts`) lets `messageDelete` and `messageDeleteBulk` include an
  uncached honeypot card so it can be re-posted. Do not remove it.
- Pending screening joins persist until role assignment or departure. The hourly job recovers completions missed while offline.

## Conventions

- `CONTRIBUTING.md` is the human-facing summary of these rules. When a convention here changes,
  update it there too.
- Use `.js` extensions in relative imports (NodeNext ESM), and `import type` for type-only imports.
- Write erasable TypeScript only (`erasableSyntaxOnly` in `tsconfig.json`, so `pnpm typecheck`
  enforces it): no parameter properties (`constructor(private x: number)`), no `enum`, no
  `namespace`. Production runs the compiled JavaScript in `dist/` and `pnpm dev` runs through
  `tsx`, so neither needs this; the tests do: Sapphire loads pieces with Node's native `import()`,
  which in Vitest reads the `.ts` sources through Node's type stripping (`test/support/resolve-ts.ts`
  only maps the `.js` import specifiers back to `.ts`), and that rejects such syntax, so a listener
  that imports such a module fails to load. Use plain fields and a `const` object (or a union of
  string literals) instead.
- `/settings` configures, the top-level moderation commands act. Settings subcommands use `set`/`clear` for
  a single value and `add`/`remove` for a list (deliberate exceptions: `halloffame exempt`/`unexempt`,
  since `halloffame add` would read like `set`, `halloffame threshold`, `games reset`, `logs messages`
  and `moderation dm`, which change a value of a set feature). A new setting gets a line, naming the command that
  changes it, in a `settingsSections` section (`features/settings/cards.ts`), and its problems in
  that section's `problems` so the overview lists them first. Keep `test/settings-card.test.ts`'s
  maximal configuration under 4000 characters per section.
- Read configuration only through `parseEnv` in `src/config/env.ts`. Add new variables to the zod
  schema **and** to `.env.example` in the same commit. Do not read `process.env` elsewhere.
- Feature logic goes in `src/features/<name>/` with an `index.ts` public surface; commands and
  listeners stay thin and call into it. Game/feature config (emojis, odds, role IDs) lives in the
  feature folder.
- Log through `this.container.logger` / `client.logger`, not `console`.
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
  can keep playing at small bets. A new faucet gets its own ledger reason, a claim function in
  `src/features/economy/` that writes in one transaction, an op in `test/fuzz-economy.test.ts` and a
  cooldown or rate check in `expectCooldownsHeld`.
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
  carry message text.

### Images

- Image commands fetch sources only from the allowlist in `src/features/imaging/urls.ts` (Discord,
  Tenor and Giphy hosts, https only, every redirect hop checked). Never widen it to arbitrary
  hosts: that is an SSRF hole.
- Fonts in `assets/fonts/` must be OFL (or similarly licensed) and committed with their licence
  file. The runtime image needs `fontconfig` and `assets/` (see the Dockerfile) to render captions,
  message screenshots and quotes.

### Tests

- New behavior and bug fixes come with tests in `test/`. To test a command end to end, build the
  client with `createClient`, load the stores, emit `Events.MessageCreate` with a stubbed message
  and assert on the replies (see `test/ping.test.ts`). No network or real token is needed.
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
  conventional prefixes (`chore(deps)`, `ci(deps)`, `build(deps)`).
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
