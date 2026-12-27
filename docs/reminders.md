# Reminders

Tincazz can remind you of something later, once or on a repeat. Reminders are personal: only you
can list, cancel or snooze yours.

## Setting one

- `/remind set in:2h text:stretch` sets a reminder. `in` is how long to wait. Units can be combined
  (`1h30m`, `2d 4h`), from **1 minute to 365 days**. The text can be up to 500 characters.
- `where:channel` or `where:dm` chooses where it arrives. Set in a server that has the bot, it
  arrives in that channel by default. Set anywhere else, it comes by DM.
- `every:1d` makes it repeat (slash only). The repeat is at least **1 hour** and at most 365 days.
- `?remind 2h stretch` does the same with the prefix. Start with `dm` or `here` to choose where
  (`?remind dm 1h30m read`). Write the time without a space (`2h`, not `2 h`).
- `/remind list` shows your pending reminders, privately, with their numbers. `?remind list` only
  points you to it.
- `/remind cancel` or `?remind cancel <number>` removes one.

You can have up to **25 pending reminders**.

## Remind me

Right-click (or long-press) a message, then Apps, then **Remind me**. It asks when and for an
optional note. The reminder links back to that message. If the reminder cannot be posted in that
channel, it comes by DM instead.

## Daily reminder

The card of a successful `/daily` (or `?daily`) has a **Remind me** button, for the person who
claimed. It saves one reminder, by DM, for when your next daily opens (midnight UTC). It says until
when you can claim it to keep your streak: the end of that UTC day. If you hold a
[streak freeze](games.md#streak-freeze), it adds that one missed day is covered. Pressing it again
does not make a second one. It is an ordinary reminder: it counts toward your 25, and `/remind list` and
`/remind cancel` work on it. Keep DMs from the server open, or it cannot reach you.

## When it arrives

A channel reminder pings only you. If, when it is due, you have left the server, are timed out, or
can no longer post in that channel (or Tincazz cannot), it comes by DM instead with a line saying
why. A repeating reminder that had to fall back to a DM then stops. If Discord is down, Tincazz
keeps trying for about 15 minutes. After that a one-off reminder gives up, and a repeating one
skips that time and carries on with the next.

If the bot was offline, a due reminder arrives once when it is back. A repeating reminder does not
send the ones it missed.

## Snooze and stop

A one-off reminder has **Snooze** buttons for 10 minutes, 1 hour and 1 day. A repeating one has a
**Stop** button. Only the person who set the reminder can press them. Delivered reminders are kept
for 7 days, so you can still snooze one that arrived a while ago.

## Privacy

Channel reminders are recorded in the server's mod log (the text, the channel and the time), so
staff can see what was set to be posted. Reminders by DM are not logged there.
