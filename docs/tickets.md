# Tickets

Tickets let members talk to the staff in private. Staff post a **panel** in a channel; a member
presses one of its buttons (or picks from its menu), answers a few questions if that kind of ticket
asks any, and gets a private thread or channel that only they and the staff see. Staff take it on,
bring other members in, and close it; a closed ticket leaves a transcript.

- [For members](#for-members)
- [Quick start](#quick-start)
- [Panels](#panels)
- [Ticket types](#ticket-types)
- [Threads or channels](#threads-or-channels)
- [Staff roles and pings](#staff-roles-and-pings)
- [Questions](#questions)
- [Handling a ticket](#handling-a-ticket)
- [Closing and transcripts](#closing-and-transcripts)
- [Limit and auto-close](#limit-and-auto-close)
- [When things are deleted](#when-things-are-deleted)
- [Permissions](#permissions)

## For members

1. Find the server's ticket panel and press the button for what you need (or pick it from the
   menu). Some kinds of tickets show a short form first.
2. Tincazz replies privately with a link to your ticket: a private thread or channel that only you
   and the staff can see. Its first message shows what you asked for and your answers.
3. Write there. Staff may **claim** it (one of them takes it on), add another member, or rename it;
   each is said in the ticket.
4. Close it yourself with the **Close** button or `/ticket close`, with an optional reason. When it
   closes, by you, the staff or on its own, Tincazz DMs you that it was closed, with the reason and
   the transcript of everything said in it (when your DMs are open).

Each server sets how many tickets you may have open at once (1 by default). At the limit, the panel
tells you which tickets you already have open. You can open one ticket a minute in a server; sooner
than that, Tincazz tells you when you can try again. If a thread ticket can't open because you can't
send messages in threads in that channel, ask the staff.

## Quick start

With **Manage Server**, one command turns tickets on:

```text
/tickets setup channel:#support staff-role:@Staff
```

It posts a panel titled **Support** in `#support` with one **🎫 Open a ticket** button, handled by
`@Staff`, and pings that role on each new ticket. Add `mode:` to choose where tickets open
([threads or channels](#threads-or-channels); threads by default). The reply says what to customise
next. It refuses a channel that already has a panel, a channel another feature uses, and a channel
where the bot lacks the [permissions](#permissions) it needs; nothing is saved when the panel
can't be posted.

The Tickets page of `/setup` does the same from its card: pick a channel, a staff role and threads
or channels, then create the panel (see [server setup](moderation.md#guided-server-setup)).

Then, if you like:

- `/tickets config transcripts channel:#ticket-logs` keeps a transcript of every closed ticket in a
  staff-only channel.
- `/tickets question add` asks members questions before their ticket opens.
- `/tickets category add` offers more kinds of tickets on the panel; `/tickets panel edit` changes
  its text.
- `/tickets config limit` and `/tickets config autoclose` set how many tickets a member may have
  open and when quiet ones close.

Every `/tickets` command needs **Manage Server** (checked again when it runs, even if you open the
command to more people in **Server Settings > Integrations**) and replies privately; each change
goes to the config log. Opening and closing tickets is not logged: the transcript channel is the
record. A staff member quarantined by [anti-nuke](moderation.md#anti-nuke) can only use the
read-only `panel list` and `question list`, and can't [handle tickets](#handling-a-ticket) either. `/settings show` has a **Tickets** section listing every
panel, ticket type and setting, with anything that stops tickets from working first.

## Panels

A panel is a card with a title, a text, and a button per ticket type (five a row) or, with
`style:Menu`, one menu listing them. A server can have up to 10 panels.

| Command                                                                     | What it does                                                                                                                                              |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/tickets panel create channel title [description] [style]`                 | Posts a new panel (title up to 80 characters, text up to 1,000). It has no ticket types yet: add them with `/tickets category add`.                       |
| `/tickets panel edit panel [title] [description] [style] [channel] [clear]` | Changes it. A new `channel` posts it there and deletes the old card; open tickets stay where they are. `clear:Description` removes the text.              |
| `/tickets panel delete panel`                                               | Deletes the panel and its ticket types, with their questions, after you press **Delete panel**. Tickets already open stay open until someone closes them. |
| `/tickets panel list`                                                       | Every panel and ticket type (mode, staff roles, questions), and the transcript channel, limit and auto-close.                                             |

The `panel` and `category` options suggest the server's panels and ticket types as you type.

`panel delete` and `category remove` can't be undone, so each first shows what would go (the
ticket types, staff roles and questions) with a confirm and a **Cancel** button. Only you can
press them, within 2 minutes, and your permissions are checked again when you confirm. Removing
one question or one staff role is not asked about: one command puts it back.

Tincazz keeps each panel posted: if someone deletes the card or purges it, it is posted again in the
same channel, and every panel is checked at startup. A panel can't go in a log channel, the
honeypot, a join gate channel, the Hall of Fame channel, the ban appeals channel or the transcript
channel.

## Ticket types

A ticket type is one button or menu entry of a panel (the commands call it a `category`). Up to 25
on one panel.

```text
/tickets category add panel:Support label:Report a member staff-role:@Moderators emoji:🚨
```

| Option        | Meaning                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `label`       | The button or menu text (up to 80 characters).                                                     |
| `staff-role`  | The first role that handles these tickets. More with `role-add`.                                   |
| `emoji`       | One emoji, or a custom emoji from a server Tincazz is in.                                          |
| `description` | A line under it in the menu (up to 100 characters).                                                |
| `mode`        | Private threads (default) or private channels: see [threads or channels](#threads-or-channels).    |
| `parent`      | For channel tickets: the channel category they open in (otherwise at the top of the channel list). |
| `welcome`     | The first message of its tickets (up to 1,000 characters).                                         |
| `ping`        | Ping its staff roles when a ticket opens (default yes).                                            |

`/tickets category edit` changes any of these, and its `clear` option removes the emoji,
description, welcome or parent. `/tickets category remove` removes the type and its questions,
once you press **Remove ticket type**.
Tickets already open keep the way they were opened.

## Threads or channels

**Private threads** (the default) open inside the panel's channel. Tincazz adds the member and, one
by one, up to 50 members of the type's staff roles it knows of. Anyone with **Manage Threads** in
that channel can see every private thread there anyway. Members need **Send Messages in Threads**
in the panel's channel to talk in theirs. A thread ticket needs no extra channels and leaves
nothing behind: when it closes it is locked and archived.

**Private channels** open in the type's `parent` category (or at the top of the channel list).
`@everyone` is denied View Channel; the member, each staff role and the bot are allowed View
Channel, Send Messages, Read Message History, Attach Files and Embed Links. Everyone with a staff
role sees the ticket. When it closes, the channel is deleted after its transcript is saved.

Each ticket is named `ticket-<number>-<username>`; tickets are numbered per server.

## Staff roles and pings

A ticket's staff are members with one of its type's staff roles, or anyone with **Manage Server**.
Each type has up to 5 staff roles: `/tickets category role-add category role`
gives it another, `/tickets category role-remove category role` takes one away. `@everyone`, bot
and integration roles can't be staff roles. A new staff role applies to new tickets: let it into
an open one with `/ticket add`. A type with no staff role left is handled by Manage Server members
only (`/settings show` says so).

**Pings need a mentionable role.** Tincazz doesn't ask for Mention Everyone, so a role mention only
notifies anyone when the role has **Allow anyone to @mention this role** turned on (in
**Server Settings > Roles**). Otherwise the ticket still opens and its staff are still added, but
nobody is notified; `/tickets setup`, `category add` and `/settings show` warn about it. Turn pings
off for a type with `/tickets category edit ping:False`.

## Questions

A ticket type can ask up to 5 questions in a form before its ticket opens:

```text
/tickets question add category:Report a member label:Who are you reporting? style:Short
```

- `label`: the question (up to 45 characters, Discord's limit for a form).
- `style`: a long answer (default, up to 1,000 characters) or a short one (up to 200).
- `required`: whether it must be answered (default yes).
- `placeholder`: a hint in the empty field (up to 100 characters).

`/tickets question list` shows them numbered, and `/tickets question remove number:` removes one.
The answers appear in the ticket's first message and its transcript, shown as typed (no links,
headings or mentions render).

## Handling a ticket

The ticket's first message has **Claim** (or **Unclaim**) and **Close** buttons. `/ticket` does the
same and more, inside the ticket:

| Command                  | Who                                  | What it does                                                                                              |
| ------------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `/ticket close [reason]` | Staff and the member who opened it   | Closes it (the button asks for the reason in a form).                                                     |
| `/ticket claim`          | Staff                                | Takes it on; the first message shows who.                                                                 |
| `/ticket unclaim`        | Whoever claimed it, or Manage Server | Hands it back to the staff.                                                                               |
| `/ticket add user`       | Staff                                | Lets a member in. In a thread they must be able to see the panel's channel.                               |
| `/ticket remove user`    | Staff                                | Takes a member out (not the member who opened it). In a channel, someone with a staff role still sees it. |
| `/ticket rename name`    | Staff                                | Renames the thread or channel (Discord allows two renames every 10 minutes).                              |

Refusals are private; what staff do is said in the ticket for everyone in it. `remove` takes out
neither the member who opened the ticket nor Tincazz itself. Who counts as staff is read from the
interaction itself, so a role given or taken a moment ago already counts. Staff
quarantined by [anti-nuke](moderation.md#anti-nuke) are refused all of it, buttons included, until
they are restored; like any member, they can still close a ticket they opened themselves. In a
channel ticket, `add` and `remove` need the bot to have **Manage Roles** in that channel.

## Closing and transcripts

The first close wins. Closing:

1. Reads the whole ticket into a transcript, oldest message first.
2. Posts it, with a summary card, in the transcript channel when one is set.
3. DMs the member who opened it that the ticket was closed (with the reason), and attaches the same
   transcript. Closing goes on after 3 seconds if the DM is slow.
4. Locks and archives a thread ticket, with a closed note; deletes a channel ticket.

When the ticket stays (a thread, or a channel kept as below), whoever closed it is told privately
whether the transcript was posted and whether the DM reached the member.

**If Discord doesn't answer** during a close (an outage, a dropped connection), the ticket is left
closing: it has no controls, can't be claimed or closed again and no longer counts against the
member's limit. Tincazz finishes it at its next hourly check or when it restarts, and the thread or
channel stays until then. Before it tries again to delete a channel, anything written there since
the transcript is saved as a second file (in the transcript channel, or by DM to the member when
there is none); if that file can't be posted, the channel is kept. A step is not repeated once it worked, except that after a restart in the
middle of a close the transcript, the DM or the closing note can arrive a second time. A thread or
channel that no longer exists, or that the bot can no longer see, is closed without a transcript.

**The transcript** is a `.txt` file: the ticket number and type, the server, who opened, closed and
claimed it (names and IDs), the close reason and the form answers, then every message with its time
(UTC), author name and ID and text, files as their name and link, embeds and stickers. It stops at
5,000 messages or 8 MB and says so. Files are not copied: their links are Discord's and stop working
after a while, so save any file you need before closing.

Tincazz keeps a closed ticket's form answers for 30 days, then removes them from its database
(within an hour). The ticket's first message and transcripts already in Discord keep them.

**Privacy.** A transcript holds everything said in the ticket, so:

- Transcripts only go to a channel `@everyone` can't read. `/tickets config transcripts` refuses
  any other, and each close checks it again: if the channel became public, or the bot can no longer
  post there (it needs View Channel, Send Messages, Attach Files and Read Message History), the
  transcript is not posted, and a channel ticket is **kept** instead of deleted (with a note
  saying so) so nothing is lost. Staff delete it once they have what they need. The transcript
  channel can't be the honeypot, a join gate channel, the ban appeals channel or a panel's channel.
- **The member who opened the ticket gets the full transcript**, staff messages included, whether
  or not a transcript channel is set. Don't discuss in a ticket what the member shouldn't read.
- Without a transcript channel, the member's DM is the only copy once a channel ticket is deleted.

`/tickets config transcripts` without a channel stops posting transcripts.

## Limit and auto-close

- `/tickets config limit count:` sets how many tickets one member may have open at once, 1 to 10
  (1 by default). Whatever the limit, a member can open one ticket a minute.
- `/tickets config autoclose hours:` closes an open ticket after that many hours without a message
  from a member (bots' messages don't count), 1 to 720; `0` turns it off (the default). An hourly
  job closes up to 25 quiet tickets a run, oldest first, each with its transcript and the reason
  "No messages for N hours".

## When things are deleted

| What                                     | What happens                                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The panel's card                         | Posted again in the same channel.                                                              |
| The panel's channel                      | The panel is deleted with its ticket types; the config log says so. Ticket channels stay open. |
| A ticket's thread or channel             | The ticket is closed, without a transcript.                                                    |
| A channel holding ticket threads         | Its threads go with it, so their tickets close, without a transcript.                          |
| A staff role                             | It is no longer staff of any ticket type; the config log names the types.                      |
| The `parent` category of channel tickets | New channels open at the top of the channel list; the config log says so.                      |
| The transcript channel                   | Transcripts stop until you pick a channel again; the config log says so.                       |
| The member who opened a ticket leaves    | Their open tickets close ("The member left the server"), with transcripts.                     |

A ticket that was halfway open when the bot restarted is completed if its first message was already
posted. Otherwise its thread or channel is deleted and it no longer counts against the member's
limit; if Discord refuses that delete, Tincazz tries again every hour. A ticket whose thread or
channel was deleted while the bot was offline is closed at startup, with no transcript. If the bot
missed the delete some other way, the ticket is closed when its member, at their limit, tries to
open another; for a ticket type with a form they are asked to choose it once more. A close cut off
by a restart is finished at startup. When Tincazz leaves a server, its tickets and panels are
deleted with the rest of the server's data after 30 days.

## Permissions

What the bot needs, beyond seeing the server:

| For                                     | Where                                     | Permissions                                                                                                   |
| --------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Any panel                               | The panel's channel                       | View Channel, Send Messages, Read Message History                                                             |
| Thread tickets                          | The panel's channel                       | Also Create Private Threads, Send Messages in Threads, Manage Threads                                         |
| Channel tickets                         | Server-wide, and in the `parent` category | View Channel, Send Messages, Read Message History, Attach Files, Embed Links; Manage Channels in the category |
| `/ticket add` and `remove` in a channel | The ticket channel                        | Manage Roles                                                                                                  |
| Transcripts                             | The transcript channel                    | View Channel, Send Messages, Attach Files, Read Message History                                               |

Discord only lets a bot grant permissions it has itself, so it needs the channel ticket permissions
server-wide to give them to the member and staff. Every one is in the bot's invite link (see the
README's [Add it to your server](../README.md#add-it-to-your-server)); `/setup` and `/settings show`
list what is missing.
