# privacy: `/privacy export`

A member gets a JSON file with what the bot stores about them, in every server. The command is
`src/commands/general/privacy.ts`; it is a utility, so it works in DMs and without the bot in the
server. What is stored, for how long, and how to ask for deletion: `docs/privacy.md`.

## Rules

- The user is always `interaction.user`. There is no option to name someone else, and the reply is
  always private.
- **Nobody else is in the file**: no ID, name or text of another person. Write a role instead
  (`staff`, `other member`, `the bot`) or a count.
- **Staff's side is withheld**: reasons and moderators of cases, who decided an appeal and why,
  notes on coin changes, and internal notes (`action` `note`) entirely. Protection records
  (anti-nuke, its trusted users and quarantines) too. `withheldText` tells every user the same
  categories; the file never says whether there is a row, and a server that holds nothing else
  about the user is not named.
- `sections.ts` picks every field by hand, so a new column is not in the file until someone adds it.

## Adding a user ID column

`test/privacy-export.test.ts` fails until the column is in the export or left out for a reason:

1. The user's own data: add a section (or a column to one) in `sections.ts`. Name the column in
   `columns` when rows are looked up by it, or in `shows` when an entry only says what it means.
   Few rows per user use `all`; lists that can be long use `paged`, on an index that starts with
   the server and the user. A list that grows with every play goes in `historySections`.
2. Otherwise add it to `notExported` with the true reason. Data about the user that staff keep from
   them also needs a line in `withheldText`.
3. New text columns show up in the test "never appear": allow only the user's own words.

Then update the storage table in `docs/privacy.md`.

## How the file is made

- `file.ts` (`buildExport`): personal sections, then each server's small sections, then the
  histories, smallest first, each with a fair share of the room left. A list that does not fit loses
  its oldest entries and is named in `leftOut` at the end of the file. The file is not one moment's
  snapshot: a long transaction would hold up every other write.
- Reads are pages of `privacyExport.pageRows` with a turn of the event loop after each. Never hold a
  `.iterate()` across an `await`: it blocks the connection for everyone.
- `serversQuery` finds the servers by seeking through an index that starts with `guild_id`. No index
  starts with the user, and none is needed.
- The text is compressed while it is written. Up to `maxFileBytes` the plain `.json` is sent, which
  a phone can open; above it the `.json.gz`. Both limits are in `config.ts`.
- `export.ts` (`sendExport`): one export per user and `maxConcurrent` in total, in memory. The
  cooldown is given back (`cooldownTaken` in `src/cooldown.ts`) whenever no file was delivered.
  Nothing is written, so after a crash or restart the user runs it again.
