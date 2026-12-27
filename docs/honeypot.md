# Honeypot

The honeypot is a channel nobody should post in. A warning card in it says so. Hijacked
accounts and spam bots that post in every channel post there too, and Tincazz softbans them:
a ban that deletes their last hour of messages across the server, followed at once by an unban,
so the account can rejoin once its owner has secured it. Staff set it up with
`/settings honeypot`.

## Setting it up

1. Pick or create a text channel that every member can see. Spam scripts often start at the top
   of the channel list, so place it near the top.
2. Run `/settings honeypot set channel:` (Manage Server and Ban Members). Tincazz posts the
   warning card there.
3. Optionally give it a less obvious name with `/settings honeypot rename`, or have it renamed on
   a schedule with `/settings honeypot rotate` (see [Channel names](#channel-names)).
4. Check `/settings show` (the Protection page). It lists what the bot is missing, and warns when
   `@everyone` can't view the channel, post in it or attach files there: an account that can't
   post is never caught, and most spam carries an image. That warning is fine to ignore when a
   role every member has (such as the [join gate](moderation.md#join-gate) role) allows them.

`/settings honeypot clear` stops it and removes the card. The kick total is kept.

## What happens when someone posts

| Who posts                                    | What Tincazz does                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| A member                                     | DM card, then the softban, a **Honeypot kick** card in the mod log            |
| Staff (Manage Messages or Administrator)     | A DM card explaining they weren't kicked, and a 🍯 reaction if Discord allows |
| The server owner                             | The same as staff                                                             |
| A user-installed app, for a member's command | Treated as that member's message (see below)                                  |
| A bot, webhook or system message on its own  | Nothing                                                                       |

- **The DM** goes out before the ban (after it there's no shared server to send from). It says
  the account may be compromised, links Discord's recovery guide and says they may rejoin. Tincazz
  waits at most 2 seconds for it. During a raid the bot sends at most 10 honeypot DMs per
  10 seconds and 40 per minute across all servers, so it doesn't look like a DM spammer itself;
  past that the softban still happens and the mod log card says the DM was not delivered.
- **Staff and the owner** get their explanation DM at most once per 10 minutes each (the 🍯
  reaction comes every time), and those DMs don't count towards the raid limit.
- **The softban** wipes the member's messages from the last hour in every channel. If the unban
  fails, the card says the member is still banned.
- **User-installed apps**: an app a member added to their own account can post for a hijacked
  account in any server. Discord marks its reply to a command or button with the member who used
  it and who installed the app. When the member who used it installed it, only on their own
  account, Tincazz counts the reply against that member. The ban wipe only removes the member's
  own messages, so Tincazz also deletes the app's message; the card names the app. Replies from
  bots added to the server (including when the app is installed both ways, and this bot's own) are
  ignored like any bot message, and so is an app's reply to someone pressing a button on another
  user's app message (the one who pressed it did not add the app).
- **Bursts**: a burst of messages from one account is handled once. For a minute afterwards
  further messages from it are only deleted.
- **When it can't softban** (no Ban Members, the member's highest role is at or above the bot's,
  a staff action on that member is running, someone already banned them, or Discord didn't return the member, uncached or
  behind a user-installed app's reply, so it can't tell whether they're staff), it deletes the
  message and posts a **Honeypot failed** card saying why. A ban that staff or another bot placed
  first stays: Tincazz checks right before its own ban, and stops if Discord doesn't answer.

## The warning card

The card shows the number of kicks and when the last one happened (as "last 5 minutes ago",
rendered by each member's Discord, so it stays current without edits). After a kick the card is
edited in place a few seconds later, once for a whole burst. If anyone deletes it, alone or in a
purge, Tincazz posts it again, and it checks the card when it starts.

## Channel names

Some spam scripts skip a channel called "honeypot". The bot can rename the channel for you:

- `/settings honeypot rename` picks a name from Tincazz's list, different from the current one.
  `/settings honeypot rename name:` uses yours instead (letters, numbers, dashes, underscores
  and emoji; spaces become dashes); while you type, it suggests names from the list.
- `/settings honeypot rotate every:daily` (or `weekly`) gives it a new name from the list on a
  schedule, checked every hour. The first comes within the hour, or a day (a week) after the last
  rename by the bot if that was more recent.
  `every:off` stops it, keeping the current name. Moving the honeypot to another channel,
  clearing it or deleting its channel turns the rotation off too (the reply says so), since it was
  approved for that channel.

Every name on the list tells people not to post there (`do-not-post`, `chat-closed`,
`general-do-not-post`, `links-not-here`, `quiet-zone` and so on), and none says "honeypot". Some
carry words spam scripts may look for, such as chat, general, links or media.

Discord allows two renames of a channel every 10 minutes, renames by staff in Discord included.
Tincazz renames a channel at most once per 10 minutes, and never waits out Discord's limit: if
Discord refuses for now, nothing changes and the reply says so (a scheduled rename tries again the
next hour). A rename Discord rate limited or rejected (a missing permission, say) doesn't count
towards those 10 minutes; one from `rename` that Discord didn't confirm does, since it may have
gone through. A scheduled one Discord didn't confirm is tried again the next hour.

Renaming needs **Manage Channels** in the honeypot, for the bot and for the staff member using
`rename` or turning `rotate` on. If a scheduled rename can't happen (a missing permission, a
refusal, a channel Tincazz can't find, or three scheduled renames in a row Discord never answered),
Tincazz posts one
**Honeypot rename failed** card to the config log and lists the problem in `/settings show` until
a rename works or the rotation is changed; it alerts again only after one of those. A rejected
scheduled rename is retried each hour, quietly. Scheduled renames are
otherwise quiet; renames and rotation changes by staff go to the config log.

## Permissions

| Action                     | Staff need                                        | The bot needs                                                               |
| -------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------- |
| Set the honeypot           | Manage Server and Ban Members                     | Ban Members; View Channel, Send Messages and Manage Messages in the channel |
| Rename it, or rotate names | Manage Server, and Manage Channels in the channel | View Channel and Manage Channels in the channel                             |
| Softban                    | (automatic)                                       | Ban Members, and a highest role above the member's                          |

Keep the bot's role above the roles members can give themselves (colour or ping roles), or a
member holding one of those can't be softbanned.

## Not included

These ideas from other honeypot bots were left out on purpose:

- **A permanent ban option.** Most accounts caught are hijacked, and their owners get them back.
  A ban Tincazz places should also be a case (history, appeals), which a softban is not. Staff
  can `/ban` from the mod log card.
- **Custom DM and card text.** A DM sent on the server's behalf with staff-written links would be
  a phishing channel; the text stays fixed.
- **Forwarding the message to the log.** The mod log may be readable by people who can't read the
  honeypot; message evidence stays opt-in through [message logging](moderation.md#message-logging-and-privacy).
- **Random-character names, recreating the channel daily, posting "warm-up" messages, several
  honeypots, searching the server for leftover messages, invites in the DM and a timeout before
  the softban**: either confusing for members, noisy, or needing permissions and APIs out of
  proportion to what they add.
