# help: the paged help card

One file per page in `pages/`: home, games, images, effects, social, avatar templates, coins, gamba, coinflip and dice,
giveaways, Hall of Fame, reminders, tickets, setup, moderation, AI chat. Coin amounts, odds, wager
limits, ticket limits and effect names are read from the features' config, but the pages also have
numbers typed by hand in their prose (the latest
10 coin changes, the 28-day timeout limit, the `delete-hours` choices, two renames every 10
minutes): check the page's text when such a rule changes. Every image
effect name is an alias of the effects page and every `/act` action name one of the social page.
The effects page lists every effect by family (one line each) and the values some take, all read
from the effect registry (`features/imaging/effect-registry.ts`); the images page only points to
it. `hp:*` custom IDs. Each page stays under Discord's 4000 characters and 40 components
(`test/help.test.ts`). Home (a text and a separator per topic) is at the component limit: one more
topic needs a change to its layout first. When a page is full of characters, move a section to the
page it fits better instead of dropping facts: moderation holds staff actions, cases, appeals and
logs, protection the raid tools, join gate, honeypot and anti-nuke. The tickets page reads its limits and
permission names from `features/tickets/config.ts`; the setup page (the welcome, `/setup` step by
step, `/settings show`, role panels, the role shop, the invite's permissions) counts `botPermissions`, and owns the `setup`,
`settings`, `invite`, `permissions`, `prefix`, `rolepanels`, `selfroles` and `roleshop` aliases.

## Where to change things

- A line about a command: the page it belongs to in `pages/`, and nothing else. A test fails when a
  registered command is on no page.
- A page's menu entry, its text on the home page (`summary`) or the words that open it
  (`aliases`): the `topic` object at the top of the same file. A new alias also goes in the `known`
  list of `test/fuzz-help.test.ts`, which must match `topicAliases` exactly.
- A new topic: a file in `pages/` exporting a `topic` (copy a short one, `games.ts`) and its entry
  in `helpTopics` (`topics.ts`, the registry, in menu order).

| File            | What it holds                                                                      |
| --------------- | ---------------------------------------------------------------------------------- |
| `pages/*.ts`    | One `topic` each: menu entry, home summary, aliases and text. `home.ts` lists them |
| `page.ts`       | The `HelpTopic` type and what pages share (`betRange`, `times`, `andList`)         |
| `topics.ts`     | The registry (`helpTopics`), page names and the alias lookup (`parseTopic`)        |
| `cards.ts`      | `helpPage`: the card around a page (title, topic menu, Home button)                |
| `custom-ids.ts` | The `hp:*` custom IDs, which hold a page's key: never rename a key                 |

`mention.ts`: `@bot help ...` is the help command only when nothing follows or one help topic does
(`helpClaimsMention`); a sentence is left to AI chat. `HelpCommand.messageRun` and the AI chat
listener both use it.
