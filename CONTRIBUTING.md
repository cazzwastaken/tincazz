# Contributing to Tincazz

Thanks for wanting to help. Bug reports, ideas and pull requests are all welcome. This guide covers
how to get set up and what a pull request needs to be merged. [AGENTS.md](AGENTS.md) holds the
full conventions (layout, a "where to change things" table, database, Discord quirks, economy rules)
and applies to humans as much as to AI agents. Game rules for players are in
[docs/games.md](docs/games.md), and the operator guide is [docs/deploy.md](docs/deploy.md).

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Bugs**: search the [issues](https://github.com/cazzwastaken/tincazz/issues) first, then open
  one with the bug report form.
- **Small fixes** (typos, docs, an obvious bug): open a pull request directly.
- **New features or larger changes**: open an issue first so we can agree on the design before you
  spend time on it. This matters most for anything touching the economy or gamba odds, which are
  tuned on purpose (see "Economy and gamba" below).
- **Security issues**: do not open a public issue. Report them privately through
  [GitHub's private vulnerability reporting](https://github.com/cazzwastaken/tincazz/security/advisories/new).

Issues labelled `good first issue` or `help wanted` are good places to start.

## Setup

You need Node.js 24+ (see `.node-version`), [pnpm](https://pnpm.io) and a Discord bot of your own
to test with. Do not test against the production bot.

1. Fork the repository and clone your fork.
2. Create a test application and bot as described in
   [Add it to your server](README.md#add-it-to-your-server), and invite it to a private test server.
3. Install and run:

   ```sh
   pnpm install
   cp .env.example .env   # set DISCORD_TOKEN, and DEV_GUILD_ID to your test server
   pnpm dev
   ```

Setting `DEV_GUILD_ID` makes slash commands register to your test server instantly instead of
globally. Discord applies install types and contexts to global commands only, so leave it empty to
try the user app.
The SQLite database is created under `./data/` on first start.

## Making a change

1. Branch off `main` with a descriptive name: `feat/<thing>`, `fix/<thing>`, `docs/<thing>`.
2. Put feature logic in `src/features/<name>/` and keep commands, listeners and interaction handlers
   thin. Sapphire loads pieces automatically, so never register them by hand.
3. Prefer slash commands for new user-facing features.
4. Write erasable TypeScript only (`erasableSyntaxOnly`, enforced by `pnpm typecheck`): no
   parameter properties, `enum` or `namespace`. The built bot runs compiled JavaScript and
   `pnpm dev` uses `tsx`, but the tests load pieces with Node's native type stripping, which
   rejects that syntax.
5. Add or update tests in `test/` (see "Tests" below).
6. If you change `src/db/schema.ts`, run `pnpm db:generate --name <change>` and commit the generated
   migration in `drizzle/` with it.
7. If you add an environment variable, add it to the zod schema in `src/config/env.ts` **and** to
   `.env.example` in the same commit. Read config only through `parseEnv`.
8. Games run through the shared animation flow: `runAnimatedGame` (settle, error text, show,
   and a lock for existing card updates) with a `GameSurface` for slash and prefix commands, and a single transactional settle in
   the feature that uses `settleStake` (bet, then payouts) from `src/features/economy/`. Do not
   hand-roll the bet and payout ledger steps.
9. Guild specifics (log channels, auto-roles, the jackpot role, game channels, the Hall of Fame
   channel and its exemptions) are per-guild
   settings in `src/features/settings/`, set by staff with `/settings`. Never hard-code role,
   channel, server or emoji IDs in the code (the reel emojis are application emojis found by name).
   `/settings` subcommands use `set`/`clear` for a single value and `add`/`remove` for a list (Hall of
   Fame `exempt`/`unexempt`, `threshold`, `games reset`, `logs messages` and `moderation dm` are
   deliberate exceptions), and a
   new setting gets a line in a `/settings show` section (`settingsSections` in
   `src/features/settings/cards.ts`) that names the command changing it. A card the bot keeps
   posted in a channel (the honeypot card, the join gate panel) goes through `syncedCard` in
   `src/features/ui/card-sync.ts` rather than a copy of its edit and re-post logic.
10. Every command and context menu takes its install types and contexts from `everywhere` or
    `serverOnly` (`src/features/install/`). An `everywhere` command is also listed in
    `utilityCommands`. A server component or modal handler extends `ServerInteractionHandler`; a
    utility one is listed in `utilityHandlers` instead, and one a server feature uses from a DM
    (the ban appeal button and form) in `dmHandlers`: it ignores interactions from a server, reads
    the server from its custom ID and checks the presser.
11. A new table with a `guild_id` column is added to `guildTables` (`src/features/guilds/purge.ts`),
    which `purgeGuild` deletes from.
12. Keep the docs in step: the README feature list and the `/help` cards for user-visible behavior,
    [docs/games.md](docs/games.md) for rule or payout changes, and AGENTS.md (layout, conventions)
    plus this file when a convention changes.

For moderation, enforce the staff member's authority separately from the bot's. Use the
guild-scoped case store before making a Discord mutation, and don't replay unresolved actions.
A destructive bulk action (like a purge) asks for a Confirm button from the same moderator, checks
their permissions again before dispatch, and keys its case on the original command's interaction
ID, so a repeated press finds the case instead of acting twice. An automatic action (such as the end
of a timed ban) keys its case on a deterministic interaction ID (`expire:<ban case>`), names the
bot as the actor, takes the same per-user guard as staff actions and leaves a refused or
unconfirmed write to staff instead of retrying it. One that follows a staff action (a warning
escalation, `escalate:<warning interaction>`) names that moderator instead, runs under the same
guard right after it, applies only if the moderator and the bot both pass the action's own checks,
and goes through the same write path as the top-level moderation commands rather than a copy of it.
Anti-nuke follows the same rules for roles: it saves a quarantine's roles before removing them and
sends each removal once, with the `Tincazz anti-nuke` audit prefix that `moderation/rest.ts` never
retries. It counts staff bans and kicks through the bot against the staff member, and never counts
an automatic action (one whose actor is the bot).
Configuration changes and bot-health alerts (a setting the bot can't carry out, for an admin to
fix) belong in the config log; moderation actions and enforcement in mod; economy events in
economy. Message evidence is opt-in and must not widen access to its source: bind the checked
destination and recheck it before REST dispatch. Call `markOwnDelete` before the bot deletes a user's
message and `markOwnBanPurge` before it sends a ban that deletes messages. Don't log Discord errors
from log sends; they can carry private text.

## Checks

CI runs exactly this, and a pull request cannot be merged until it passes:

```sh
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

`pnpm lint:fix` applies Biome's formatting and safe fixes (Markdown included). CI also fails when `drizzle/` and the
schema drift apart, and builds the Docker image for every pull request.

## Tests

- Every bug fix and new behavior comes with a test. A bug fix should include a test that fails
  without the fix.
- Keep logic testable without Discord: plain functions in `src/features/`, covered by
  [Vitest](https://vitest.dev).
- Anything that parses user input (bets, custom IDs, option strings) also gets
  [fast-check](https://fast-check.dev) property tests (see `test/fuzz-*.test.ts`).
- Anything that moves coins must be covered by the model-based run in `test/fuzz-economy.test.ts`.
- To test a command end to end, build the client with `createClient`, load the stores and emit an
  event with a stubbed message or interaction (see `test/ping.test.ts`). Tests use
  `openDatabase(':memory:')` and never need a token or network access.

## Economy and gamba

The economy is balanced deliberately. Changes here get extra review:

- Gamba targets a ~1% house edge. `test/gamba-evaluate.test.ts` fails if the return leaves
  98.5–99.5%. Pot prizes are capped per bet (`pot.maxWinPerBet`) so a huge pot never makes a
  spin profitable on average; the same test guards it.
- Gamba stays low-volatility: most of the return sits in the common pairs. Do not move it into rare
  tiers to make a headline multiplier bigger.
- Dice payouts (`returnBps` in `src/features/dice/config.ts`) return 99%.
  `test/dice-evaluate.test.ts` fails if the return leaves 98.5–99.5%.
- A new coin faucet needs its own ledger reason, a claim function in `src/features/economy/` that
  writes in one transaction, and coverage in `test/fuzz-economy.test.ts`.
- Image commands fetch sources only from the allowlist in `src/features/imaging/urls.ts`; never
  widen it to arbitrary hosts (SSRF).
- Add fonts to `assets/fonts/` only if they are OFL (or similarly licensed), with their licence
  file. The runtime image needs `fontconfig` and `assets/` to render captions, message
  screenshots and quotes.

Explain the reasoning (and the numbers) in the pull request.

## Commits

We use [Conventional Commits](https://www.conventionalcommits.org):

```
type(scope): imperative summary in lower case
```

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`,
  `revert`.
- Keep the summary around 72 characters or fewer, with no trailing period, e.g.
  `feat(moderation): add timeout command`.
- One logical change per commit, and every commit should pass the checks on its own. Use the body to
  explain _why_ when it is not obvious.
- Mark breaking changes with `!` and a `BREAKING CHANGE:` footer.

## Pull requests

- Fill in the pull request template, link the issue it closes (`Closes #123`) and keep the PR
  focused on one thing.
- Include screenshots of new or changed cards and messages.
- Mention any manual step a deploy needs: a new intent or permission, a `.env` variable or a
  `docker-compose.yml` change. Merges to `main` deploy automatically, so these must be done first
  (see [docs/deploy.md](docs/deploy.md)).
- A maintainer reviews every PR. Address feedback with new commits; force-pushing your own branch is
  fine, force-pushing `main` never is.

## Secrets

This repository is public. Never commit tokens, `.env` files, private server or user IDs, or logs
that contain them. If you leak a bot token, reset it in the Discord Developer Portal right away:
removing it from git history is not enough.

## License

By contributing, you agree that your contributions are licensed under the
[GNU General Public License v3.0](LICENSE) (GPL-3.0-only), the same license as the project.
