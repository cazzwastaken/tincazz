# Role panels

Panels members pick their own roles from: staff post one with `/rolepanels`, members press a button
or choose from a menu, and the bot gives, takes or swaps the role. Staff guide:
`docs/role-panels.md`.

## Files

| File              | Role                                                                             |
| ----------------- | -------------------------------------------------------------------------------- |
| `config.ts`       | `rolePanelLimits`: panels per server, roles per panel, text lengths              |
| `custom-ids.ts`   | `rp:*` IDs: server, panel and role; a menu carries the role as its value         |
| `store.ts`        | Panels and their roles; `rolePanelRoleTaken`, `rolePanelChannelTaken` (a leaf)   |
| `checks.ts`       | `rolePanelGiveProblem`, `rolePanelTakeProblem`, `rolePanelChannelProblem`        |
| `cards.ts`        | The panel card                                                                   |
| `panel.ts`        | `rolePanelCards`, a `syncedCards` sync: edited on change, re-posted when deleted |
| `press.ts`        | `pressRolePanel`: every check and role write of a press                          |
| `interactions.ts` | Answers a press privately, for the button and menu handlers                      |
| `commands.ts`     | The `/rolepanels` subcommands and the delete prompt's `rolePanelDeleteConfirm`   |
| `list-text.ts`    | What `panel list` says, for every panel or one in full                           |
| `autocomplete.ts` | The `panel` and `role` option choices                                            |
| `cleanup.ts`      | Panels of a deleted channel, panel entries of a deleted role                     |
| `log-text.ts`     | `RolePanelChange` and its config log card text                                   |

## Rules

- **Anyone can press the button**, so a role follows the join gate's rules: `gateRoleAssignProblem`
  (its strict permission list), `gateOverwriteProblem`, and no role another feature uses. They are
  asked when the role is added and again at every press, since a role changes after setup.
- **An ID only says which.** A press looks the panel and role up again and must come from the
  message the panel row names, so an old card, a moved panel's card or a reused panel number gives
  nothing.
- **A role is on one panel per server** (the primary key). Otherwise a second panel would get around
  an "only one" panel.
- **Each side refuses the other.** The verification role, always-roles, auto-roles, the jackpot
  role, ticket staff roles, the giveaway manager role and shop roles can't be on a panel, and those
  settings refuse a panel's role (`rolePanelRoleTaken`). A giveaway's winner role refuses one too. A new
  feature that gives a role a meaning adds itself to `checks.ts` and calls `rolePanelRoleTaken`. The
  same goes for channels (`rolePanelChannelTaken`); only a ticket panel may share one.
- **Who may change panels**: Manage Server and Manage Roles, read from a fetched member, never while
  quarantined, asked again on Confirm. Whatever puts a role in front of members (add, edit, move)
  needs the caller above it, except the owner. Taking a role off or deleting a panel only reduces
  what members can do, so it asks for no rank.
- Staff changes go to the config log. Presses are logged nowhere.

## A press

1. A member's presses run one at a time in a server (`tryBegin`); one that comes meanwhile changes
   nothing and says so. `lockMember` is not used: holding it would make a ban of that member
   refuse as busy.
2. The member is fetched fresh. Refused: quarantined (both ways, since the quarantine rows say
   which roles to give back), in screening, not verified while a join gate panel is on, or about
   to be kicked by the age check.
3. "Only one": everything is checked first, then the other roles come off, then the new one goes on.
   A member never ends with two.
4. Each write is one request for one role, never a list, and is checked again as it leaves the queue
   (`withModerationDispatch`).

What a stop leaves: after the removals, a member without a role; picking again finishes it, and the
reply names what is gone. A write Discord never answered is reported as not confirmed, never as
done, and nothing after it runs.

## Staff changes and restarts

- **Create** saves the row, then posts. Not posted: the row goes again. Cut off: the startup check
  posts it.
- **Move** saves the new channel without a message, posts there, then deletes the old card. Not
  posted: `undoRolePanelMove` restores the row unless someone changed it since. Cut off: the startup
  check posts it in the new channel; the old card stays, and its presses are refused.
- **Anything else** saves, then edits the card. A failed edit is said in the reply and done by the
  next check; presses follow the row, not the card.
- A choice in the menu redraws the card (`scheduleRefresh`), since a member's client keeps the
  choice and won't send the same one twice.
- A custom emoji the bot no longer knows is left out of the card: Discord refuses the whole message
  for one bad emoji.
