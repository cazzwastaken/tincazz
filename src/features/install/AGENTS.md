# install: install types, contexts and handler base class

`everywhere` and `serverOnly` (install types and contexts), `utilityCommands`, `utilityHandlers`,
`dmHandlers`, `botMissing` and the `ServerInteractionHandler` base class.
`test/install-types.test.ts` and `test/install-guard.test.ts` check the lists and install types.

## Rules

- Every command and context menu picks `everywhere` or `serverOnly`, so enabling User Install
  cannot expose a server command by default. A new utility also goes in `utilityCommands`, or the
  global `BotInServer` precondition refuses it in servers without the bot. Utilities must not
  assume a cached guild or channel (`interaction.guild` can be null while `guildId` is set); the
  image commands' `messageRun` returns early outside a guild.
- Server components and modals extend `ServerInteractionHandler` and implement `parseServer` (not
  `parse`), which answers privately in a server without the bot. Only utility handlers skip it, and
  they are listed in `utilityHandlers`.
- The one other exception is a server feature used from a DM, where there is no server (the Appeal
  button of a ban DM and its form): listed in `dmHandlers`, such a handler ignores every
  interaction that has a `guildId`, reads the server from its custom ID, checks the bot is still
  there (`client.guilds.cache`) and that the presser is the user it was sent to, and never relies
  on `interaction.channel`.

`permissions.ts` is the one list of server permissions the bot uses (`botPermissions`, each with
the setup areas it blocks when missing), the invite link's integer (`botPermissionBits`) and
`inviteUrl`. A feature that makes the bot use a new server permission adds it there; the README's
"Add it to your server" table and integer must match it, and every permission
`moderation/permissions.ts` checks must be in it under the same name;
`test/bot-permissions.test.ts` checks both. Request a permission only for code that uses it.
