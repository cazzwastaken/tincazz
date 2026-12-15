# ui: shared Components V2 card helpers

`card-sync.ts` keeps a card posted in one channel per guild (edit, re-post on delete or purge,
startup check), used by the honeypot card and the join gate panel. A new card the bot keeps posted
goes through `syncedCard` rather than a copy of its edit and re-post logic.

`names.ts` makes names safe to show: `cleanDisplayName` and `markdownName` (no link, invite embed,
mention markup or formatting in the bot's voice; details in `src/features/social/AGENTS.md`), with
`NameOptions` for a longer limit or another fallback than a social name's. Every user or server
name the bot puts into its own text (social lines, the honeypot DM's server name) goes through
`markdownName`, not `escapeMarkdown` alone, which leaves links and invites working.
