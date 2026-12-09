# ui: shared Components V2 card helpers

`card-sync.ts` keeps a card posted in one channel per guild (edit, re-post on delete or purge,
startup check), used by the honeypot card and the join gate panel. A new card the bot keeps posted
goes through `syncedCard` rather than a copy of its edit and re-post logic.
