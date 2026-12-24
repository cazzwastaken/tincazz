# help: the paged help card

Pages: home, games, images, effects, social, avatar templates, coins, gamba, coinflip and dice,
giveaways, Hall of Fame, reminders, tickets, setup, moderation, AI chat (`helpPages`). Also the
topic menu and aliases. Coin amounts, odds, wager limits, ticket limits and effect names are read
from the features' config, but `cards.ts` also has numbers typed by hand in its prose (the latest
10 coin changes, the 28-day timeout limit, the `delete-hours` choices, two renames every 10
minutes): check the page's text when such a rule changes. Every image
effect name is an alias of the effects page and every `/act` action name one of the social page.
The effects page lists every effect by family (one line each) and the values some take, all read
from the effect registry (`features/imaging/effect-registry.ts`); the images page only points to
it. `hp:*` custom IDs. Each page stays under Discord's 4000 characters and 40 components
(`test/help.test.ts`); moderation is close to the characters and home (a text and a separator per
topic) to the components, so trim before adding there. The tickets page reads its limits and
permission names from `features/tickets/config.ts`; the setup page (the welcome, `/setup` step by
step, `/settings show`, the invite's permissions) counts `botPermissions`, and owns the `setup`,
`settings`, `invite`, `permissions` and `prefix` aliases.

## Where to change things

Adding a topic: `topics.ts` (`helpPages`, `topicInfo`, aliases), the page in `cards.ts` with its
line on the home page (a `homeSummary` case, which the typecheck requires), `test/help.test.ts`
and `fuzz-help.test.ts`. A new alias also goes in that fuzz test's `known`
list, which must match `topicAliases` exactly.

`mention.ts`: `@bot help ...` is the help command only when nothing follows or one help topic does
(`helpClaimsMention`); a sentence is left to AI chat. `HelpCommand.messageRun` and the AI chat
listener both use it.
