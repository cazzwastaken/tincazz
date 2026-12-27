# Roles

Tincazz can give roles by itself (auto-roles and always-roles) and change them for staff (`/role`).
The role that members get by pressing a **Verify** button is part of the
[join gate](moderation.md#join-gate), roles that members pick themselves are in
[role panels](role-panels.md), and the gamba jackpot role is in [games](games.md#the-pot).

| You want to                                                      | Use                             |
| ---------------------------------------------------------------- | ------------------------------- |
| Give new members (or new bots) a role once, when they join       | `/settings autorole add`        |
| Make sure every member has a role, and give it back when it goes | `/settings alwaysrole add`      |
| Change one member's roles                                        | `/role add` or `remove`         |
| Give everyone a role, or take it from everyone, one time         | `/role add-all` or `remove-all` |
| Let members pick a role themselves                               | [`/rolepanels`](role-panels.md) |

## What a role needs

- The bot needs **Manage Roles**, and its highest role must sit above the role. If a role stops
  working, look here first: `/settings show` says when a role can't be given.
- The role must sit below your own highest role, unless you own the server.
- `@everyone` and roles managed by an integration (bot roles, the booster role) can't be used.
- Auto-roles, always-roles, the jackpot role and `add-all` or `remove-all` refuse a role with
  moderator permissions: Administrator, Manage Server, Roles, Channels, Messages, Webhooks,
  Nicknames, Threads, Events or Expressions, Ban, Kick, Moderate, Mute, Deafen or Move Members,
  Mention Everyone and View Audit Log. If a role gains one later, Tincazz stops giving it.
- The join gate's verification role can't be an auto-role, an always-role or the jackpot role:
  members would get it without verifying.
- A role on a [role panel](role-panels.md) can't be an auto-role, an always-role or the jackpot role
  either: members give it to themselves.
- A role sold in the [role shop](games.md#roles) can't be any of these, nor be on a role panel, and
  the shop refuses their roles in turn. This lasts until the last member who bought the role for a
  limited time has lost it. A role panel never gives or takes such a role, even if it ends up on one.
  A role someone bought for good can go on a panel once it is no longer sold, but the panel never
  takes it off its buyer.

## Auto-roles

With **Manage Server**:

- `/settings autorole add role:@Member` gives the role to every new member. Add `target:bots` to give
  it to new bots instead. You can have up to 10 roles for members and 10 for bots.
- `/settings autorole remove role:@Member` stops it. Give the same `target` you added it with.
  People who already have the role keep it.

An auto-role is given once per join. Members who were there before don't get it (use `/role
add-all`), and it isn't given back if someone removes it. Someone who leaves and joins again gets it
again. Someone who joins while Tincazz is offline doesn't get it.

## Always-roles

- `/settings alwaysrole add role:@Member` (**Manage Server** and **Manage Roles**) gives the role to
  every human member, now and later. Members already in the server get it in the background. You can
  have up to 10. Bots never get them.
- `/settings alwaysrole remove role:@Member` (**Manage Server**) stops it. Members keep the role.

If someone takes the role from a member, Tincazz gives it back. After 5 times in 10 minutes for the
same member and role it stops, so it doesn't fight another bot, and says so in the config log; the
hourly check below still gives it back. Once an hour it looks for members who are missing the role, which also covers the time it
was offline. To take the role from members, use `/settings alwaysrole remove` first: `/role remove` and
`remove-all` refuse an always-role.

## When a new member gets them

1. If the [join gate](moderation.md#join-gate) has an age check, it decides first. An account it
   kicks gets no role.
2. If your server uses Discord's membership screening, Tincazz waits until the member has passed it.
   It remembers who is waiting, also over a restart, and checks again every hour.
3. Then the auto-roles and always-roles are given. This doesn't wait for the **Verify** button, so
   don't let any of these roles open the channels behind the gate.

Someone in an [anti-nuke](moderation.md#anti-nuke) quarantine doesn't get back the roles it holds,
not even by leaving and joining again.

## /role

For staff with **Manage Roles**:

- `/role add role:@Artist user:@sam` and `/role remove role:@Artist user:@sam` change one member. If
  the role has moderator permissions, you must have those permissions yourself (the owner and
  administrators have them all).
- `/role add-all role:@Member` and `/role remove-all role:@Member` change every member. `target`
  picks who: members (the default), bots or both. You first see the role, who it reaches and the
  most members that can change, and have 2 minutes to confirm.

A server runs one of these at a time, and there is no undo. If Tincazz restarts, the run stops: run
the command again, and members already done are skipped. Staff in an anti-nuke quarantine can't use
`/role`, and a run they started stops.

## Where it is logged

- **Mod log**: `/role` changes, the result of a run for everyone, and always-roles given back.
- **Config log**: auto-roles and always-roles added or removed, and any role Tincazz couldn't give,
  with the reason.

When a role is deleted in Discord, Tincazz takes it out of these settings and says so in the config
log.
