# Contributing to Tincazz

Thanks for wanting to help. Bug reports, ideas and pull requests are all welcome. This guide covers
how to get set up and what a pull request needs to be merged. [AGENTS.md](AGENTS.md) holds the
full conventions (layout, where to change things, database, Discord quirks, economy rules) and
applies to humans as much as to AI agents. Most feature folders in `src/features/` have their own
AGENTS.md with that feature's rules; read it before changing the feature. Game rules for players are in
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
   [Run it yourself](README.md#run-it-yourself), and invite it to a private test server.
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
4. Write erasable TypeScript only (no parameter properties, `enum` or `namespace`); the reason is
   in AGENTS.md "Conventions".
5. Add or update tests in `test/` (see "Tests" below).
6. If you change `src/db/schema.ts`, run `pnpm db:generate --name <change>` and commit the generated
   migration in `drizzle/` with it.
7. If you add an environment variable, add it to the zod schema in `src/config/env.ts` **and** to
   `.env.example` in the same commit. Read config only through `parseEnv`.
8. Games run through the shared animation flow (`runAnimatedGame`) and settle in one transaction
   with `settleStake`; do not hand-roll the bet and payout ledger steps (AGENTS.md "Where to
   change things" and `src/features/animation/AGENTS.md`).
9. Guild specifics (the command prefix, log channels, auto-roles, the jackpot role, game channels, AI chat, the
   honeypot, the Hall of Fame channel and its allowed channels) are per-guild settings in `src/features/settings/`, set by staff with
   `/settings`. Never hard-code role, channel, server or emoji IDs in the code (the reel emojis are
   application emojis found by name). A new setting follows the `/settings` naming and
   `/settings show` rules in `src/features/settings/AGENTS.md`. A card the bot keeps posted in a channel goes
   through `syncedCard` in `src/features/ui/card-sync.ts`.
10. Every command and context menu takes its install types and contexts from `everywhere` or
    `serverOnly` (`src/features/install/`), and handlers follow the rules in AGENTS.md "Discord and
    Sapphire" and `src/features/install/AGENTS.md`. A feature that makes the bot use a new server
    permission adds it to `botPermissions` (`src/features/install/permissions.ts`) and to the
    README's permission table and invite integer; `test/bot-permissions.test.ts` checks they agree.
11. A new table with a `guild_id` column is added to `guildTables`
    (`src/features/guilds/purge.ts`), which `purgeGuild` deletes from. A change to what is stored or
    sent to another service also updates [docs/privacy.md](docs/privacy.md).
12. Keep the docs in step: the README feature list and the `/help` cards for user-visible behavior,
    the feature's guide in [docs/](docs/) ([games](docs/games.md) for rule or payout changes,
    [effects](docs/effects.md), [templates](docs/templates.md), [quotes](docs/quotes.md),
    [social](docs/social.md), [honeypot](docs/honeypot.md), [moderation](docs/moderation.md)...),
    and AGENTS.md (layout, conventions) plus this file when a convention changes.

Moderation, the join gate, appeals and anti-nuke have their own safety rules (staff authority
checked separately from the bot's, cases reserved before any Discord write, uncertain actions never
replayed, destructive actions confirmed by the same moderator). Read
`src/features/moderation/AGENTS.md` and the AGENTS.md of the feature you change. Configuration
changes and bot-health alerts belong in the config log, moderation actions in mod, economy events in
economy (`src/features/logs/AGENTS.md`), and Discord errors from log sends are never logged. Message
evidence is opt-in and must not widen access to its source: bind the checked destination and
recheck it before REST dispatch.

## Checks

Before opening a pull request:

```sh
pnpm check
```

`pnpm check` is shorthand for `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. While
working, `pnpm test:changed` runs only the tests affected by your changes since `origin/main`.
`pnpm lint:fix` applies Biome's formatting and safe fixes (Markdown formatting included).

CI runs a `static` job (lint, typecheck, build, and a check that `drizzle/` matches the schema) and
the tests in 4 shards, both gathered by the `check` job, and builds the Docker image in the
`docker` job. `main` requires a pull request with `check` and `docker` green.

Property tests use a pinned seed, so a run on an unchanged tree gives the same result. Replay a
failure with `FUZZ_SEED=<integer>` (the seed it printed), or explore new inputs with
`FUZZ_SEED=random`, which the nightly workflow (`nightly.yml`) does every day.

## Tests

- Every bug fix and new behavior comes with a test. A bug fix should include a test that fails
  without the fix.
- Keep logic testable without Discord (plain functions in `src/features/`, covered by
  [Vitest](https://vitest.dev)). Input parsing, coin movement and end-to-end command tests have
  extra requirements; see AGENTS.md "Tests".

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
  writes in one transaction, and coverage in `test/fuzz-economy.test.ts` (an op, and its cooldown
  or rate check in `expectCooldownsHeld`).
- Cashback stays under every game's edge per coin staked: a refund on losses alone would pay
  high-variance betting. `test/economy-cashback.test.ts` checks it against dice, coinflip and gamba.

Explain the reasoning (and the numbers) in the pull request.

## Images and web pages

- Image commands fetch sources only from the allowlist in `src/features/imaging/urls.ts`; never
  widen it to arbitrary hosts (SSRF). AI chat opens pages only through `fetchPage` in
  `src/features/ai-chat/pages.ts`, which refuses non-public addresses; never fetch a URL from a
  message or a search result any other way.
- Add overlay sprite sheets to `assets/effects/` only if they are CC0 (or as free), with their
  source and licence in that folder's README; never a clip lifted from a meme, film or stock site.
- Add fonts to `assets/fonts/` only if they are OFL (or similarly licensed), with their licence
  file. Production has no other fonts: the runtime image needs `fontconfig` and `assets/` to render
  captions, message screenshots, quotes, templates and social cards.
- Image jobs share the bot's event loop and a 20 second timeout. Keep per-pixel work yielding
  between pages and within the encode budget (`src/features/imaging/AGENTS.md` and
  [image performance](docs/internals/image-performance.md)).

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

- Every change to `main` goes through a pull request; `check` and `docker` must be green.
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
