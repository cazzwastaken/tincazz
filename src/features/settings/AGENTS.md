# settings: per-guild settings and /settings show

Per-guild settings store: log channels, auto-roles, game channels (unrestricted by default; once
restricted, an empty list pauses games until an admin allows a channel or resets the restriction;
`gameChannelDenied` gates game commands and buttons), their cards and role assignment, and
`/settings show`: `view.ts` builds the view, `cards.ts` holds the section registry (overview with
problems first, then Logs, Moderation, Protection, Members and roles, Games and community, each
line naming its command) and `st:section` is the menu's ID. The convention for a new setting (a
line in `settingsSections`, its `problems`, the 4000 character test) is in the root "Conventions".
