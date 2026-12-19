# install: install types, contexts and handler base class

`everywhere` and `serverOnly` (install types and contexts), `utilityCommands`, `utilityHandlers`,
`dmHandlers`, `botMissing` and the `ServerInteractionHandler` base class. The rules for using them
are in the root "Discord and Sapphire notes"; `test/install-types.test.ts` and
`test/install-guard.test.ts` check the lists and install types.

`permissions.ts` is the one list of server permissions the bot uses (`botPermissions`, each with
the setup areas it blocks when missing), the invite link's integer (`botPermissionBits`) and
`inviteUrl`. The README's "Add it to your server" table and integer must match it, and every
permission `moderation/permissions.ts` checks must be in it under the same name;
`test/bot-permissions.test.ts` checks both. Request a permission only for code that uses it.
