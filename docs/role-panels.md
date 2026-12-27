# Role panels

A role panel is a message members pick their own roles from: colours, pronouns, pings, teams. Staff
post it in a channel, and a member presses a button (or picks from a menu) to get a role, and again
to give it back. Roles that Tincazz or staff give are in [Roles](roles.md).

- [For members](#for-members)
- [Quick start](#quick-start)
- [Panels](#panels)
- [Roles](#roles)
- [Which roles a panel can offer](#which-roles-a-panel-can-offer)
- [What a press checks](#what-a-press-checks)
- [When things are deleted](#when-things-are-deleted)
- [Permissions](#permissions)

## For members

Press a role's button, or pick it in the menu, to get it. Do the same again to give it back. Some
panels give **one role at a time**: picking another swaps it. Tincazz replies privately with what
changed, and nobody is pinged.

If the server has a Verify button or a rules screening, finish that first.

## Quick start

With **Manage Server** and **Manage Roles**:

```text
/rolepanels panel create channel:#roles title:Colours mode:Only one
/rolepanels role add panel:Colours role:@Red emoji:🔴
/rolepanels role add panel:Colours role:@Blue emoji:🔵
```

The first command posts the panel; each role you add appears on it right away.

## Panels

- `/rolepanels panel create` posts a panel with a title and an optional text.
  - `mode`: **Any number** (the default) lets a member hold every role of the panel, **Only one**
    lets them hold one at a time.
  - `style`: **Buttons** (the default) or a **Menu**.
- `/rolepanels panel edit` changes any of these, if your highest role is above every role on the
  panel. `channel:` moves the panel: it is posted in the new
  channel first, and stays where it was if that fails. Naming the channel it is already in posts it
  again if it is missing. `clear:Description` removes the text.
- `/rolepanels panel list` shows every panel, its roles and what is wrong with it. Add `panel:` to
  see one in full, with each label.
- `/rolepanels panel delete` asks first. Members keep the roles they picked.

A server can have 10 panels with 25 roles each. When you change a panel to **Only one**, members who
already hold several of its roles keep them until they pick again; then only the one they pick
stays.

A panel goes in a text or announcement channel. It can't be a log, honeypot, Hall of Fame, ban
appeals, ticket transcript or verification channel, and those settings refuse a panel's channel in
turn. A ticket panel may be in the same channel.

## Roles

- `/rolepanels role add` puts a role on a panel. `label:` is its text (the role's name by default)
  and `emoji:` an emoji for it, standard or from a server Tincazz is in.
- `/rolepanels role edit` changes the label or emoji. `clear:Emoji` removes the emoji.
- `/rolepanels role remove` takes a role off its panel. Members who have it keep it;
  `/role remove-all` takes it from everyone.

A role can be on one panel only, so an **Only one** panel can't be got around with a second panel.

## Which roles a panel can offer

Anyone who sees the panel can use it, so the rules are the strict ones of the
[verification role](moderation.md#join-gate). A role must:

- be below Tincazz's highest role, and below your own unless you own the server;
- not be `@everyone` or managed by an integration;
- have no moderator permissions, on the server or through a channel overwrite;
- not be the verification role, an always-role, an auto-role, the gamba jackpot role, a ticket staff
  role, the giveaway manager role or a role sold in the [role shop](games.md#roles). Those settings
  refuse a panel's role in turn, and so does the winner role of a new giveaway.

A role that lets its holders into a private channel is your choice to offer: Tincazz checks for
moderator permissions, not for what a channel holds.

## What a press checks

All of the above is checked again at every press. A role that got a moderator permission, or moved
above Tincazz, since you added it is no longer given; the member is told to tell the staff, and
`/rolepanels panel list` and `/settings show` say what is wrong. Members can still give back a role
that became dangerous.

A member can't use a panel while they:

- haven't finished Discord's rules screening;
- haven't verified, when the server has a [join gate](moderation.md#join-gate) panel. If you turn
  the gate on later, members who were already there need the verification role too;
- are held by [anti-nuke](moderation.md#anti-nuke). It gives their own roles back when they are restored.

A swap takes the old role off before it gives the new one. If Discord refuses the second step, the
member is told which role is gone, and picking again finishes the swap.

## When things are deleted

- **The panel's message**: Tincazz posts it again. Use `/rolepanels panel delete` to remove a panel.
- **The panel's channel**: the panel goes with it. The config log says so.
- **A role**: it is taken off its panel. The config log says so.
- **An old copy of a panel** that Tincazz couldn't delete gives nothing: it points to the current
  one.

The config log records what staff change about panels. What members pick is not logged and not
stored.

## Permissions

| Action                       | Staff                                                                             | Tincazz                                               |
| ---------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Create, edit or move a panel | Manage Server and Manage Roles, a role above the panel's roles to edit or move it | View Channel and Send Messages in the panel's channel |
| Add or edit a role           | Manage Server and Manage Roles, a role above that role                            | Manage Roles, and a role above that role              |
| Remove a role or panel       | Manage Server and Manage Roles                                                    | None                                                  |
| Pick a role                  | None (any member who passed screening and the join gate)                          | Manage Roles, and a role above that role              |

Staff that anti-nuke quarantined can only use `panel list`.
