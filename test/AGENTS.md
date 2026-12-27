# test: how to write tests here

Vitest, one `test/<area>-<topic>.test.ts` per topic, helpers in `test/support/`. No network and no
real token: `testEnv` is enough to build the client. New behavior and bug fixes come with a test.

## Running

- `pnpm test test/<name>.test.ts`: one file takes 2 to 5 seconds, so run the files you touched, then
  `pnpm check` at the end. The whole suite takes minutes and CI splits it into 4 shards.
- One test: `pnpm test test/<name>.test.ts -t "<test name>"`. Always name the file: `-t` alone loads
  every test file before it skips them (30 s).
- The slowest files render images (`imaging-render*.test.ts`, up to a minute each). A file runs its
  tests one after another in one worker, so split a file that takes longer than that.
- `pnpm test:changed` picks the tests for your changes (`--list` only prints them). Vitest follows
  imports, but Sapphire loads pieces from their folders, so for a command, handler or listener
  `scripts/select-tests.ts` picks the tests that load the stores and name it in quotes
  (`'dice'`, `/dice`), for the last two also those of the features it imports. It fails when a
  changed source file has none. A feature file selects only the tests that import it: run the
  tests of its commands too.
- `vitest.config.ts`: 20 s per test, logs kept for failing tests only, two setup files
  (`support/resolve-ts.ts`, `support/fast-check.ts`), `.claude/**` never collected.

## A command, end to end

Build the client with `createClient(testEnv)`, load the stores once per file (Sapphire keeps
global state, so a second client in one process loses its built-in preconditions), emit the event
with a stub and assert on the replies. `test/ping.test.ts` is the smallest example of both forms;
the one below (imports left out) is the usual shape with the helpers.

```ts
let client: ReturnType<typeof createClient>;
beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});
beforeEach(() => {
  container.db = testDatabase();
});

it('/balance shows the wallet', async () => {
  const interaction = makeChatInput(client, { commandName: 'balance', userId: '1' });
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1));
  expect(cardText(interaction.reply.mock.calls[0]?.[0])).toContain('coins');
});
```

A prefix command is a message, from `makeMessage` in `support/message.ts`:

```ts
const message = makeMessage(client, '?balance');
client.emit(Events.MessageCreate, message as never);
await vi.waitFor(() => expect(message.reply).toHaveBeenCalledTimes(1));
```

User `1` sends it in channel `3` of server `2`. A third argument replaces whole fields: `{ author:
makeUser('7') }`, `{ attachments }`, `{ guild: messageGuild('2', { fetch }) }`, `{ channel:
messageChannel({ permissionsFor }) }`. Do not write another message stub. Wait with `vi.waitFor` on
the spy, not with a fixed sleep.

## Rules

- **Database**: `testDatabase()` assigned to `container.db`: a copy of one database migrated once
  per file (about 2 ms), the same as `openDatabase` gives. `openDatabase(':memory:')` migrates each
  time (about 30 ms), and `test/repo-invariants.test.ts` allows it only in the tests of migrating
  itself. `openDatabase(path)` is for a test that needs a database file.
- **Property tests**: anything that parses user input (bet strings, custom IDs, option strings,
  prefix arguments) also gets fast-check tests in a `test/fuzz-*.test.ts`. Code that moves coins is
  covered by the model-based run in `test/fuzz-economy.test.ts`: extend it for a new way to earn or
  spend.
- **Seeds**: `support/fast-check.ts` pins one seed for every property without its own, so an
  unchanged tree gives an unchanged result. A failure prints its seed: replay it with
  `FUZZ_SEED=<integer> pnpm test test/<file>.test.ts`, or explore with `FUZZ_SEED=random` (as
  `nightly.yml` does daily). A property that sets its own `seed` is not moved by `FUZZ_SEED`, so
  new ones leave it out.
- **Snapshots** (`test/__snapshots__/`): only `settings-registration` and
  `image-command-registration`, the registered option trees. Update one with
  `pnpm test test/<file>.test.ts -u` only for a registration change that is meant, in the same
  commit; an unexpected diff there is a bug in the change.
- **Pieces load through Node**: Sapphire imports commands, listeners and handlers with Node's own
  loader, so they hold their own copy of a feature module. Reach shared state through `container`
  (or a helper such as `installNativeHallRunner`), not through a module imported by the test.
- **`test/repo-invariants.test.ts`** guards the promises of the AGENTS.md files (env reads,
  `.env.example`, the Layout, AGENTS.md/CLAUDE.md pairs and sizes, doc links, migration journal
  order, loadable pieces, the test database). When it fails, fix the code or doc it names; do not loosen the test.
- Keep logic that needs no Discord in plain functions and test those directly; stub Discord with
  plain objects and `vi.fn`, passed with `as never`.

## Helpers in `test/support/`

| File                | Main exports                                              | Use it for                                       |
| ------------------- | --------------------------------------------------------- | ------------------------------------------------ |
| `env.ts`            | `testEnv`                                                 | the `Env` for `createClient`                     |
| `interaction.ts`    | `makeChatInput`, `makeButton`, `makeSelect`, `makeUser`   | slash command, button and string select stubs    |
| `message.ts`        | `makeMessage`, `messageGuild`, `messageChannel`           | a message, for prefix commands                   |
| `card.ts`           | `cardText`, `cardButtons`                                 | a payload's text and its enabled button IDs      |
| `db.ts`             | `testDatabase`                                            | a migrated in-memory database, without migrating |
| `migrations.ts`     | `copyMigrations`, `readJournal`                           | the schema of an older release                   |
| `git.ts`            | `scratchGit`, `decoyRepo`                                 | git in a test's own repo, whatever `GIT_DIR` is  |
| `images.ts`         | `makeGif`, `makePng`, `makeJpeg`, `frameColor`, `pixelAt` | image fixtures with a known colour per frame     |
| `render.ts`         | `pipe`, `rungs`, `tallGif`, `expectNeverRises`            | the `imaging-render*` files and the size ladder  |
| `warp.ts`           | `pattern`, `mapOf`, `turnsDuring`                         | warp effects: distinct pixels, event-loop turns  |
| `discord-errors.ts` | `apiError`                                                | a `DiscordAPIError` with a code and a status     |
| `deferred.ts`       | `deferred`                                                | releasing an awaited path without sleeping       |
| `ledger.ts`         | `expectLedgerConsistent`                                  | every wallet equals its ledger sum               |
| `markdown.ts`       | `liveMarkup`                                              | checking that user text was escaped              |
| `fast-check.ts`     | `fuzzSeed`, `pinnedSeed`                                  | setup file (the seed); tests do not import it    |
| `resolve-ts.ts`     | none                                                      | setup file: `.js` imports to `.ts` for Node      |

Stub servers for one feature, each with the spies its tests assert on:

- `moderation.ts`: `makeModWorld`, `member`, `modIds`, `moderationCommand` (moderation, appeals,
  escalation). `antinuke.ts`: `makeNukeWorld`, `nukeMember`, `nukeRole`, `auditEntry`.
- `giveaways.ts` (`openGiveaway`, `enterAll`: rows), `giveaway-command.ts`
  (`giveawayInteraction`, `answerOf`), `giveaway-discord.ts` (`fakeGiveawayDiscord`, the runner
  against a fake Discord with a clock).
- `hall-discord.ts` (`FakeHall`, `harness`), `hall-card.ts` (`cardInput`, `allText`),
  `hall-permissions.ts` (`realGuild`, `realChannel`: discord.js' own permission maths),
  `hall-runner-stub.ts` (`stubHallRunner`, `installNativeHallRunner`).
- `roles.ts` (`resetRoleWorld`, `roleGuild`), `role-command.ts` (`commandGuild`).
- `role-panels.ts` (over `tickets.ts`, with roles that behave): `rolePanelWorld`,
  `postedRolePanel`, `pressButton`, `pressMenu`, `rolePanelCommand`.
- `social.ts`: `socialMessage`, `socialInteraction`, `freshUser`, `stubAvatarFetch`.
- `tickets.ts`: `ticketWorld`, `seedPanel`, `ticketButton`, `ticketModal`, `ticketCommand`.

`ids` in `giveaway-command.ts`, `social.ts` and `tickets.ts` are three different sets of
snowflakes, one per stub server: import the one beside the helpers you use. `apiError` has one
definition (`discord-errors.ts`, also re-exported by the moderation, anti-nuke and giveaway
helpers); `tickets.ts` keeps its own `discordError`, a refused POST.
