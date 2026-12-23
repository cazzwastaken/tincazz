# settings: per-guild settings and /settings show

Per-guild settings store: the command prefix (`prefix.ts`: `parsePrefix`, the store and
`serverPrefix`, a leaf module every feature may import; `/settings prefix` in `prefix-command.ts`),
log channels, auto-roles, game channels (unrestricted by default; once
restricted, an empty list pauses games until an admin allows a channel or resets the restriction;
`gameChannelDenied` gates game commands and buttons), their cards and role assignment, and
`/settings show`: `view.ts` builds the view, `cards.ts` holds the section registry (overview with
problems first, then Logs, Moderation, Protection, Members and roles, Games and community (giveaway
settings included, from `features/giveaways/settings.ts`), each line naming its command) and
`st:section` is the menu's ID. A deleted role is cleared from every setting that names it in the
`role-delete` listener (giveaway manager, ping and blocked roles included), each logged as
`setting_auto_cleared`. The convention for a new setting (a
line in `settingsSections`, its `problems`, the 4000 character test) is in the root "Conventions".

Membership screening and the join gate (`screening.ts`, `screening-store.ts`): a join that still
needs roles gets a row keyed by server, user and join time: `gatePending` while the gate's age
check has not decided, otherwise until Discord reports the member passed screening. The join
listener, the `member-screening.ts` listener and the hourly `pending-screenings` job call
`finishScreening`, which settles a pending gate first, then gives auto-roles once
`member.pending === false` (always-roles on the join and retry paths). The row is deleted once
auto-roles are assigned, or when the member left or rejoined (a different join time), so a
completion missed while the bot was offline is finished by the next hourly run.
