# antinuke: owner and highest-role-admin anti-nuke

Settings, trusted IDs and quarantines are in `store.ts`. A per-executor sliding window runs over
raw audit entries and applied or unconfirmed top-level moderation bans and kicks (`tracker.ts`,
`detect.ts`; in memory, deduped by ID). The quarantine and alert are in `respond.ts` (trusted
actors only alert; roles are saved before removal, an uncertain removal is never retried). Also `restore.ts`,
`health.ts` (whether protection works), the alert text (`report.ts`) and `/antinuke`
(`commands.ts`).

## Where to change things

`config.ts` (limits, the permissions it removes, the no-retry audit prefix), `tracker.ts` (what
counts, the window), `respond.ts` (quarantine, alert), `restore.ts`, `health.ts` (`status` and
`/settings show`), `commands.ts` for `/antinuke`; then `test/antinuke-*.test.ts`, the `/help` page,
`docs/moderation.md`.

## Discord notes

- `/antinuke` is for the server owner or an administrator holding the guild's highest role,
  checked at run time after fresh guild and member fetches.
- It needs View Audit Log to count bans, kicks, prunes, channel deletes and role deletes outside
  Tincazz (`GuildAuditLogEntryCreate`, already received through GuildModeration) and Manage Roles
  to quarantine.
- It counts raw audit entries in its own listener, never through the mod log budget, at each
  entry's own time and once per entry ID (one operation per prune, not per member).
- Bans and kicks through moderation commands (escalations included) count against the staff member
  in `writeCheckedMember` only when Discord applied the write or might have, regardless of whether
  the case outcome saved.
- `/raid ban` counts each user the same way. `nukeAllowance` (`detect.ts`) says how many actions
  someone has left, and it refuses a longer list. A new tool that does several counted actions at
  once asks it first, or it is a way around the limit.
- The owner and this bot are never counted (including automatic actions).
- The owner's DMs (`nukeOwnerCard`, `protectionOwnerCard`) name the server as
  `src/features/ui/AGENTS.md` says and roles through `roleNameText` or `namedRoles`
  (`markdownName`, `ui/names.ts`), never bare `escapeMarkdown`: the actor may just have renamed
  them.
- Trusted users and bots still count and alert, but their current trust or ownership is checked
  before quarantine and between role removals.
- The default 5 actions in 60 seconds can quarantine a non-owner admin responding to a raid.
- Quarantine saves the roles before removing them, one request each with the `Tincazz anti-nuke`
  audit prefix, which `moderation/rest.ts` never retries. Only a role whose row is `removed` and
  which the fresh member read shows again (someone gave it back) is taken again by a later response;
  `attempted`, `unknown` and `pending` rows are left alone. The response is tracked (`shutdown.ts`).
- It removes `dangerousPermissions`, which auto-roles and always-roles refuse (their
  `memberRoleForbiddenPermissions` is a superset), and both also skip a member's held-back roles,
  so nothing hands a quarantined role straight back. A role panel changes no role of a quarantined
  member (`role-panels/press.ts`).
- A quarantined member's staff actions through the bot are refused (`quarantineRefusal`): the
  member moderation commands, channel actions, `/raid` except `status`, appeal decisions, `/role` (whose bulk runs also stop
  once their starter is quarantined, `roles/bulk.ts`), `/settings` and its forms and selects (not
  `show` or `giveaways blocked`), `/setup`, `/eco`, every `/giveaway` subcommand except
  `entrants`, `info` and `list`, every `/tickets` subcommand except `panel list` and
  `question list`, every `/rolepanels` subcommand except `panel list`, the staff powers in a ticket (`/ticket` and its Claim, Unclaim and Close
  buttons: `ticketActionRefusal`; opening a ticket and closing one's own are no staff power and
  stay allowed), and `/antinuke` except `status` and `restore` on themselves. A Confirm prompt
  (`ui/confirm.ts`) asks again when it is pressed. A new staff entry point calls it too.
- Self-restore is deliberate: without it, a quarantined top administrator is stuck when the owner is
  away. `canRestoreSelf` (`restore.ts`) ranks them by the roles they hold plus the ones the quarantine
  took since they last joined (a removed admin must not rejoin and reclaim them), ignoring managed
  roles (the bot sits on top) and, once all members are cached, roles only bots hold. It is checked
  again before every role write, the owner gets a DM, and the quarantine stays (`kept`) if a role
  that gives them that standing could not be given back. `?antinuke restore` is the
  same thing for someone who lost Administrator, from whom Discord hides `/antinuke`. Restoring
  anyone else stays refused while quarantined.
- Keep `test/antinuke-*.test.ts` passing, including the false-positive cases.
