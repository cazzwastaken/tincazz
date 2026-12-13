# help: the paged help card

Pages: home, games, images, coins, gamba, coinflip and dice, giveaways, Hall of Fame, reminders, moderation, AI chat. Also the
topic menu and aliases, built from the economy and wager config so it cannot drift. `hp:*` custom
IDs.

## Where to change things

Adding a topic: `topics.ts` (page, `topicInfo`, aliases), the page in `cards.ts`,
`test/help.test.ts` and `fuzz-help.test.ts`.

`mention.ts`: `@bot help ...` is the help command only when nothing follows or one help topic does
(`helpClaimsMention`); a sentence is left to AI chat. `HelpCommand.messageRun` and the AI chat
listener both use it.
