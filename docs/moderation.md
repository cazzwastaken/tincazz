# Moderation

Tincazz gives staff private slash commands, numbered cases and three independent log routes. The
moderation commands only work in a server that has installed the bot. The honeypot channel, which
softbans compromised accounts, has its own guide: [Honeypot](honeypot.md), and so do support
tickets: [Tickets](tickets.md), auto-roles, always-roles and `/role`: [Roles](roles.md), and roles
members pick themselves: [Role panels](role-panels.md).

## Guided server setup

When Tincazz joins a server, it welcomes it once with a card in the server's system channel (where
Discord announces new members). Pick what the server is for, or press **Quick setup** or **More
options**: each opens a private setup card for whoever pressed it, and needs **Manage Server**. The
card pings only the person who added the bot (when it has View Audit Log) and lists any permissions
it is missing, by the features they block.

When it can't post there or there is no system channel, the server owner gets a DM pointing to
`/setup` instead. The welcome comes a few seconds after the join (Discord gives the bot its role just
after), and is not sent when the bot is added back within the 30 days a server's data is kept, nor
for a server that added the bot while it was offline.

Run `/setup` in the server with **Manage Server**. The card is private and only the person who
opened it can use its controls. Opening it, picking a destination, pressing **Next**, or
finishing does not change any settings.

The card opens on **Quick setup**. Tick what you want and press **Turn on**:

- **AI chat**, in every channel or one you choose. Questions go to an AI provider
  ([AI chat](ai-chat.md)). It is listed only when the bot has an API key.
- **AI server lookups**, which let AI chat send members, roles, channels and stats to its provider.
  Never ticked for you.
- **Staff logs**: every log without a channel yet goes to the one you choose, or beside the logs
  already set. With neither, Tincazz creates a private `#tincazz-logs` that you, administrators and
  roles with Manage Server can see (it needs Manage Channels).
- **Join and leave log** and **Deleted message log** (without the text), both in the mod log.

Choosing what the server is for ticks a suggested set, and on a server with nothing set up a
recommended set starts ticked. The page only turns things on: what is on already is not listed, and
`/settings` turns it off.

**More options** opens the rest, page by page:

1. **Logs:** The page starts with the bot's own standing: the server-level permissions it is
   missing, grouped by the features they block (with its invite link, which grants them again),
   and where its role sits, since it only gives or removes roles below its own. Both are read again
   each time the card changes, so a fix in **Server Settings > Roles** shows on the next press.
   Choose **All logs** for one staff-only destination or choose each route separately.
   Pick a text or announcement channel, then press **Set … to this channel**. Tincazz posts a
   permission check there and confirms the change after saving it. It will not use the join gate
   or honeypot channel for logs. Use `/settings logs clear` to remove an existing destination.
   The page also says whether the [join and leave log](#join-and-leave-log) is on.
2. **Message logging:** Choose **Off**, **Deleted messages, without text**, or **Edits and
   deletions, with text** to apply that mode, or skip the step. These logs only go to the mod log,
   and the [privacy checks](#message-logging-and-privacy) still apply.
3. **Optional settings:** Use the Moderation, Protection, Members and roles, or Games and
   community pages to see what is set, what missing bot permissions block, and which slash command
   to use. The pages do not turn anything on. You still set channel permissions in Discord
   yourself. Only the server owner or an administrator holding the server's highest role can manage
   anti-nuke with `/antinuke`.
4. **Finish:** A summary of what is on, what still needs attention (missing bot permissions first,
   then the problems `/settings show` lists, the first few of them) and the features not set up yet.

Run `/setup` again any time. `/settings show` still lists the full settings and any problems.

### Command prefix

Prefix commands start with `?` unless your server picks its own: `/settings prefix set prefix:!`
(Manage Server) makes `!warn`, `!help` and the rest work there, and `?` stops running them. A
prefix is 1 to 5 letters, digits and the symbols `! $ % & ( ) + , - . : ; = ? [ ] ^ { }`, with no
spaces, and it ends in a symbol (`!`, `t!`, `$$`), so it never clashes with slash commands,
mentions, channels or formatting and never turns a word into a command. `/settings prefix clear`
(or setting `?` again) goes back to the default. Changing it is slash only, so a forgotten prefix
can't lock you out; `@Tincazz help` and `/help` always work and show the prefix in use. Changes go
to the config log. A quarantined staff member's anti-nuke rescue (`?antinuke restore`) uses the
server's prefix too.

## Set up the logs

Set your destinations with `/setup`, or with **Manage Server** run `/settings logs set` for
each route you want. `/settings logs set type:all` sends all three to one channel (it posts
one confirmation there):

| Kind      | What goes there                                                                                                                                                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mod`     | Staff actions and enforcement: cases, role changes, always-roles given back, honeypot softbans, anti-nuke alerts and supported Discord-native moderation events. Optional message edit and delete logs, and the join and leave log, also go here.                      |
| `config`  | Tincazz settings changes, automatic cleanup of deleted settings targets, and alerts about a setting the bot can't carry out (an auto-role or always-role it can't give, a blocked Hall of Fame channel, a Hall of Fame with no allowed channels), for an admin to fix. |
| `economy` | Coin adjustments, jackpots, and economy-related member notices.                                                                                                                                                                                                        |

You can use one staff-only channel for all three. The bot needs **View Channel** and **Send Messages**
in each destination. Use `/settings show section:Logs` to inspect the routes and `/settings logs clear` to turn
one off. If you're upgrading, the existing `mod` and `economy` routes stay set, and a server with a `mod`
route but no `config` route gets `config` set to the same channel once, by the upgrade. After that
the routes are independent: clearing `config` doesn't send settings changes to `mod`. Commands and case storage work without a log destination.

## Staff commands

| Command                  | Use it to                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/warn`                  | Record a warning with a reason. A warning punishes nothing by itself unless the server has a [warning escalation](#warning-escalation) rule for the new count. Pick the `user`, or give a `user-id` for someone who already left (they get no DM).                                                                                                                                                                                                                                                                                                  |
| `/revoke-warning`        | Reverse a warning by its case number (`case`). The original warning and its reversal remain in the history.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/note`                  | Add an internal note. The note itself stays in the case. Works with `user` or `user-id`, so you can note someone who already left.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/timeout`, `/untimeout` | Apply or end a native Discord timeout. `duration` takes one number and unit, such as `30m`, `12h`, `7d` or `2w`, from 1 minute to 28 days. Discord handles expiry.                                                                                                                                                                                                                                                                                                                                                                                  |
| `/kick`                  | Remove a current member without banning them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `/ban`, `/unban`         | Add or remove a ban. An explicit `user-id` works for departed users. A ban keeps the user's messages unless you pick a `delete-hours` choice: the last hour, 24 hours or 7 days. A `duration` (such as `30m`, `12h`, `7d` or `2w`, 1 minute to 365 days) makes it a [timed ban](#timed-bans) that Tincazz lifts by itself; without one the ban is permanent.                                                                                                                                                                                        |
| `/case`, `/history`      | Read a case by number or browse a user's history, 10 cases a page, newest first, with **Older** and **Newer** buttons. Each line shows the action, its status, the moderator, the date and the start of the reason (a note only says it has text: open it with `/case`). Use `active-warnings:true` to see only unreversed warnings. Your staff permissions are checked again on every page. Right-click a user > **Apps** > **Mod history** opens the same private history.                                                                        |
| `/edit-case`             | Correct the reason of a case (or the text of a note) by its number. The original stays readable; see [Correcting a reason](#correcting-a-reason).                                                                                                                                                                                                                                                                                                                                                                                                   |
| `/purge`                 | Check the newest `count` messages (up to 100) in one channel, or with `until` the ones newer than a message, optionally from one `author`, and delete eligible messages after you press **Delete messages**. Pinned messages and messages about 14 days old or older are skipped. Only the moderator who ran the command can confirm or cancel, within 2 minutes. Permissions are checked again before deletion. A bulk request reports how many messages were submitted: Discord doesn't say how many still existed when it processed the request. |
| `/slowmode`              | Set a text channel's slowmode. `duration` takes `off` (or `0`), a number of seconds, or a duration such as `10s`, `5m` or `1h`, up to 6 hours.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `/lock`, `/unlock`       | Deny posting and creating threads for `@everyone` in one text or announcement channel, then restore the previous permission values. Roles and members that the channel's own permissions allow to send messages or use threads, and anyone with Administrator, can still post: the reply says how many, so you can remove those allows. This is not a server lockdown.                                                                                                                                                                              |
| `/raid`                  | Pause invites and DMs between members, see what is paused, or ban a pasted list of users at once. See [During a raid](#during-a-raid). Slash only.                                                                                                                                                                                                                                                                                                                                                                                                  |

Every staff command but `/raid` also works as a `?` command (or with [your server's prefix](#command-prefix)): `?warn <user> <reason>`, `?kick <user> [reason]`,
`?ban <user> [reason] [--duration 7d] [--delete-hours 24]`, `?unban <user-id> [reason]`,
`?timeout <user> <duration> [reason]`, `?untimeout <user> [reason]`, `?note <user> <text>`,
`?revoke-warning <case> [reason]`, `?case <case>`, `?edit-case <case> <new reason>`,
`?history <user> [--active-warnings]`,
`?purge <count> [reason] [--author <user>]`, `?purge until <message> [reason] [--author <user>]`, `?slowmode <duration> [reason]`, `?lock [reason]` and
`?unlock [reason]`. Add `--channel #channel` (or put the mention right after the count, message or duration) to a channel command to act on another channel; a channel the bot cannot find is refused, never replaced by the current one. A reason keeps your wording, quotes and line breaks included; flags can sit before or after it, and `--delete-hours` must be 0, 1, 24 or 168. A flag the command doesn't have, or a misspelled one (`--durations`), is refused with the usage instead of ending up in the reason; put text that starts with `--` in quotes to keep it. A quote you never close is a plain character and flags after it still count; when it leaves unclear whether a flag is quoted, the command is refused. A long dash your keyboard made from `--` works too (`—duration 7d`). Channel command reasons stop at 300 characters. A `?purge` leaves its own line and its confirmation prompt alone.
`?case` and `?history` DM the private card to the moderator, including any staff note text, and
leave only a delivery acknowledgment in the channel. If Discord cannot deliver the DM, the channel
reply says so without revealing the case or history. Other prefix answers are public cards, except
the `?purge` confirmation: its prompt, with the **Delete messages** and **Cancel** buttons, and the
result that replaces it once a button is pressed are plain messages, not cards. A refused `?purge`
is still a card.

Durations are one number and one unit (`s`, `m`, `h`, `d` or `w`, or the words); combinations such
as `1h30m` aren't accepted.

### Import Dyno history

Run `/settings import dyno channel:#dyno-mod-log` to preview without saving. The server owner or
staff with **Manage Server** and permission to open `/history` can run it. Both you and the
bot need **View Channel** and **Read Message History** in the source text or announcement channel.

The importer recognises the [published legacy format](https://github.com/Sinister-Auth/dyno-bot/blob/master/Dyno-moderation-master/src/ModUtils.ts#L201-L222)
from the standard Dyno bot: **Ban**, **Unban**, **Kick** and **Warn**. It skips **Softban**, **Mute**,
**Unmute** and role persistence; a Dyno mute is not a Discord timeout. Other Dyno formats are
counted as unrecognised, not guessed. Custom Dyno bots, webhooks and crossposts are not imported.

Each private report covers up to 100 messages (not 100 cases). If it gives a `before` ID, pass that
ID to the next run in the same channel to scan older messages. Set `dry-run:false` to save a batch.
Run the same batch in either mode to see how many source messages are already imported; they are
not saved twice. If the scan or its access checks fail, that batch saves nothing.

Imported cases are labelled **Dyno import** in private history. They don't send logs or DMs, repeat
actions, change active warnings, trigger escalation, set timers or take part in appeals. Staff must
still be able to read the original channel to see its imported cases, and the bot must still be
able to check access there. Deleting the channel or losing access hides those cases from views;
it doesn't delete the stored history.

### DMs to members

`warn`, `kick`, `ban` and `timeout` send the member a best-effort DM by default: what happened, the
server, the reason (unless none was given), the timeout's end and the case number. Each of these
actions takes `notify:false` to skip the DM and `include-reason:false` to leave the reason out.
Notes never send a DM, and neither do `unban`, `untimeout` or `revoke-warning`. Only current human
members can get one; a user warned or banned after leaving gets none (the reply only says so when you
set `notify` or `include-reason`). When you set `include-reason` but no DM is sent because DMs are
off (by `notify:false` or the server default), the reply says the option had no effect.

With **Manage Server**, `/settings moderation dm notify:<on/off> include-reason:<on/off>` changes
the server's defaults; the per-action options still override them. The change is posted to the
config log. While [ban appeals](#ban-appeals) are on, bans DM by default even when the server
default is off, since the DM carries the **Appeal** button; `notify:false` still skips it.

A kick or ban notice is sent just before the removal, so a member can receive it even if Discord then
refuses the action; the private response says so. Check that response for delivery; a blocked DM
does not stop or undo an action. Write reasons as if the member will read them, because by default
they do.

Actions that would change nothing are refused without a case: banning a user Discord already lists
as banned without a `duration` when the ban has no end to remove (if Discord can't confirm either
way, the ban is refused too) and removing a timeout from a member who isn't timed out. While the bot itself is timed out, every moderation command
write is refused before a case is recorded or a DM is sent.

### Warning escalation

Warning escalation is off until a server adds a rule. With **Manage Server**:

- `/settings escalation add warnings:3 action:timeout duration:1d` makes the third active warning
  also time the member out for a day. `action` is `timeout` (a `duration` is required, up to 28
  days), `kick` (no duration) or `ban` (a `duration` from 1 minute to 365 days makes it a
  [timed ban](#timed-bans); without one the ban is permanent).
- `warnings` is 1 to 20, one rule per count and at most 10 rules per server. Adding a rule for a
  count that already has one replaces it.
- `/settings escalation remove warnings:3` removes the rule. `/settings show section:Moderation`
  lists the rules, and the overview says whether escalation is on. Changes go to the config log.

A rule applies when a new `/warn` brings the member's **active** warnings (those
`/history active-warnings:true` lists: revoked ones don't count) to exactly its count. A count
past every rule does nothing more, and a revoked warning lets the same rule apply again when the
count comes back to it. Adding a rule does not apply it to members who already have that many warnings.

The action is a case of its own, linked to the warning (**Related case**; `/case` on the warning shows **Escalated to** with that
case's status, such as applied or failed), recorded before Discord
is asked and never sent twice. Its moderator is the staff member who warned, so Discord's audit
reason names them, and its card says it was automatic. It runs right after the warning, under the
same per-member guard as every moderation action, so two moderators warning the same member at once
can't both trigger it: the second is told another action is still running.

The staff member who warned and the bot must both be allowed to take the action, exactly as if the
moderator had run it: the action's permission (see [Permissions](#permissions)) and a role above the
member's (the owner is exempt from their own check). A member who left can still be banned, but not
timed out or kicked, a ban rule leaves a user who is already banned alone, and a timeout rule
leaves a member already timed out for longer alone. Otherwise the warning stands, the
reply says the escalation was skipped and why, and the mod log gets an **Escalation skipped** card
naming the warning, the rule and what to do. If Discord refuses the action or its answer is lost, the
case is **failed** or **unconfirmed**, its card says it was automatic, and it is not retried. If
the bot hits an internal error (such as a database error) while applying the rule, the warning still
stands and is DMed, and the reply says the escalation rule couldn't be applied.

The member gets one DM for both: the warning, its reason (unless left out), that their warning count
led to the timeout, kick or ban, and both case numbers. It follows the warning's `notify` and
`include-reason` choices (or the server's defaults), and is sent before a kick or ban, like any
removal notice. If the escalation is skipped or fails before its DM, the plain warning DM is sent
instead.

### Timed bans

`/ban duration:7d` bans as usual and saves when the ban is due to end. The DM, case card,
`/case` and `/history` show the requested end, and `/settings show section:Moderation`
counts the timed bans still waiting. When the time comes, Tincazz checks that the ban still exists, records an
**Unban** case whose moderator is the bot (the card says **automatic** and names the ban's case) and
lifts the ban once. It keeps its own timer, so a ban ends within moments of its time, and it catches
up on bans that ended while the bot was offline.

Running `/ban` again for a user who is already banned changes only the end, with its own case
and without sending a new ban (Discord already has one; sending it again would only add an audit
entry). With a `duration` it sets a new end, and the reply says so when the ban was permanent until
then, for example one made by someone else. Without a `duration` it removes the end, making the ban
permanent. `delete-hours` is refused for a user who is already banned: nothing would be deleted.

A timed ban stops being Tincazz's to lift when:

- Staff lift it with `/unban`, or anyone bans or unbans the user outside Tincazz (in Discord or
  with another bot). Tincazz can see outside changes with **View Audit Log**. Changes it sees
  while sending the pre-ban DM don't cancel the new ban's end. If the audit log confirms a change
  after Tincazz's ban but before Discord answers, the reply tells staff no automatic unban is scheduled.
- Discord holds a ban with a different reason from the one Tincazz recorded, or the audit log
  shows it was replaced. Tincazz leaves it in place and posts a **Timed ban not lifted** card.
- Staff gave an existing ban an end with `/ban duration`, but Tincazz can't verify that it
  hasn't been replaced. The same reason can belong to a newer ban, even when it contains a Tincazz
  case number. Tincazz keeps the ban and tells staff if it can't read reliable audit history,
  the original end was set more than 45 days ago, or an older timer lacks reliable evidence
  of when Tincazz took over the ban.

For bans Tincazz sent, it checks the full reason and looks for a replacement in the retained
audit log, even if the original entry is older than 45 days. If it sees a possible replacement
but can't tell which ban is newer, it leaves the ban in place for staff. If another moderator
copies the exact reason and Tincazz can't see the replacement, it may not detect the change.
Discord also can't make the final check and unban one operation: a manual change can still race the unban.

If Discord can't say whether the user is still banned, or the server is unavailable, Tincazz tries
again every 5 minutes; a server that removed the bot keeps its timed bans until its data is purged.
Reading a ban needs **Ban Members**. Without it Tincazz keeps every timed ban, asks Discord nothing
(a refused request only counts against the bot), posts one **Timed bans can't be lifted** card to
the mod log (automatic, with what to do) and checks again every hour. The card is posted once until
a ban in the server can be read again, also across restarts, and `/settings show` lists the problem
while timed bans wait. Once the permission is back, the waiting bans are lifted at the next check.
A ban that fails or waits never delays the others: only a sent unban is followed by a short pause.
Every automatic card goes to the mod log, so while timed bans wait and no mod log is set,
`/settings show` says so.
If Discord refuses or rate-limits the unban, or its answer is lost, Tincazz never tries it again on
its own: the case is **failed** or **unconfirmed** and the mod log card says it was automatic and
how to finish it with `/unban`. A staff action on the same user waits for an
expiry in progress, and the other way round. A [honeypot](honeypot.md) softban (a ban and an immediate unban) uses
the same per-member guard: while a moderation action or an expiry for that member is running, it does
not softban, deletes the message and posts a **Honeypot failed** card saying why, so its unban can
never undo a ban staff are placing.

### Cases and outcomes

Replies are private and name the member or channel acted on. Case numbers are scoped to the
server. `/case` shows the target and the moderator as mentions with their IDs (readable even
after someone leaves) and a status: **applied**, **failed** (Discord refused it), **unconfirmed**
(Discord's answer was lost; check its audit log) or **in progress**. Each case posts one card to the mod log,
titled with its number and action (such as **Case #12 · Ban**) and coloured by severity: red for kicks
and bans, gold for timeouts, warnings and channel restrictions, green for reversals, blue for notes.
It names the member (or channel) and the moderator as mentions with their IDs, and carries the reason,
with Markdown, links and mentions shown as plain text. Note text never leaves the case: the card only
says to open it with `/case`. Keep the mod log staff-only. Discord also stores the audit reason
for native actions in its audit log.

`/purge until:<message>` (or `?purge until <message>`) checks everything newer than one message,
given by its link (**Copy Message Link**) or ID. That message itself stays. Use it instead of
`count`, not with it. The message must be in the channel you purge: add `channel` for another one.
It checks the newest 100 messages at most, including any posted before you confirm, and the reply
says so if it stops before reaching your message. Running it again gets further only if the last run
deleted something: skipped messages, such as other people's with `author`, count toward the 100.

Check the case and Discord's current state if a punishment has an unconfirmed outcome or if a
command was interrupted. Discord and the case store are separate systems: Tincazz does not replay
an uncertain punishment after restart. If Discord answered but the bot couldn't save the outcome,
the case stays pending and the mod log still gets a card saying what Discord did and that the local
record wasn't saved. When the bot starts, any case still pending (cut off by a restart, or one whose outcome couldn't be saved) is marked
**unconfirmed** and gets a mod log card; a large backlog is capped at five cards per server plus one
summary card listing the rest.
For locks, avoid editing the affected `@everyone` bits while a Tincazz lock is active. If Discord's
current overwrite no longer matches the lock, inspect and reconcile it before attempting to restore.
A purge is all or nothing: Discord deletes the whole batch or none of it. If its answer is lost,
the case is **unconfirmed** and pressing the button again shows that case instead of deleting again.
Locking can desynchronize a channel from its category. Check category permissions after unlocking,
especially if the category changed while the channel was locked.

Discord-native moderation performed outside Tincazz can appear in the mod log but does not create a
Tincazz case. Delete events don't reliably say who deleted a message; they are not staff attribution.
Case records remain in the server's database until the server's data is purged. Discord log posts
are ordinary channel messages; decide how long to keep them and who should be able to read them.

### Correcting a reason

`/edit-case case:12 reason:<new reason>` fixes a typo or adds what you learned later. It changes
what staff see in Tincazz and nothing else:

- `/case` shows the new reason marked **edited**, the original, and who edited it and when.
  `/history` shows the new reason marked _(edited)_. The mod log gets a card with both wordings (for
  a note, only that it was edited).
- **Discord does not change.** Its audit log and the reason in its ban list keep the original, and
  so do cards already in the mod log. The member is not told and keeps the DM they got.
- An [appeal](#ban-appeals) of the ban works as before. Its card shows staff the new reason, marked
  as edited; the banned user never sees the edit.

You can edit your own cases. With **Manage Server** you can also edit those of other moderators and
the bot's automatic ones. Either way you still need the permission the case's action needs (Ban
Members for a ban, and so on; for a channel case, in that channel, which you must also be able to
see, or in the server once the channel is gone). Someone whose only staff permission comes from a
channel's own overwrites can't use the command, as with `/case`. You can't edit a case about yourself.

A case still in progress, an imported Dyno case and an edit that changes nothing are refused. A case
can have 10 edits; after that, add a `/note`. If two people edit at once, both edits are kept and the
later one is shown.

## Ban appeals

Appeals are off until an admin picks a staff-only channel with `/settings appeals set channel:`
(**Manage Server**). Tincazz refuses a channel `@everyone` can read or one used by a Verify panel,
since an appeal shows the ban reason and what the banned user wrote. It needs **View Channel**,
**Send Messages** and **Read Message History** there. Recovery uses the bot's existing **Message
Content** intent to identify its appeal cards. The optional `ping-role:` is pinged by each new
appeal card; it must be a staff role with **Allow anyone to @mention this role** turned on (Tincazz
has no Mention Everyone). If it later stops being mentionable, cards are posted without the ping;
if it is deleted, the ping is cleared and the config log says so. Setting appeals again without
`ping-role:` pings nobody.
`/settings appeals clear` turns appeals off; both go to the config log, and deleting the channel
turns appeals off too (the config log then counts the open appeals whose cards went with it).
When a banned user's appeal can't get through for a reason staff must fix (the appeals channel is
gone, public or refuses the bot's post, or the bot lost **Ban Members**), the config log gets one
**Ban appeals can't get through** card, until an appeal goes through or appeals are set again.

While appeals are on:

- **Every ban DM carries an Appeal button**: `/ban`, timed bans and bans from a
  [warning escalation](#warning-escalation) rule. Ban DMs are sent by default, even when
  `/settings moderation dm` turned DMs off; `notify:false` on the ban (or on the warning that
  escalates) still skips it. A user banned by `user-id` after leaving gets no DM, so no button.
  Neither does anyone banned with [`/raid ban`](#ban-a-list-of-users).
- **The button works from the DM.** It opens a form (20 to 1,000 characters). The button only
  works for the banned user, for a ban that went through (applied, or unconfirmed by Discord) and
  that no later unban lifted, while appeals are still on. When the form is sent, the current
  Discord ban must match the original case's audit reason. Each ban case can be appealed once.
  Older buttons that don't identify the original ban can't be used; contact staff instead.
  Invisible and control characters are removed, and the text is shown as typed in a code block:
  no mention, link, heading or Markdown renders.
- **Pressing the button again** shows where the appeal stands: still with staff (Tincazz checks
  its card, and posts it again if the card or its channel is gone), accepted, denied with the
  reason, or closed because the ban was lifted. This still works after appeals are turned off.
- **The appeal is posted in the appeals channel** with **Accept and unban** and **Deny**. Both need
  **Ban Members**, checked again on every press, and staff that [anti-nuke](#anti-nuke)
  quarantined are refused. The first decision wins; a second press says who decided first. The
  card names the user (mention, username and ID), and its **History** button shows staff who may
  use `/history` the user's moderation history privately. `/case` on the ban shows the appeal's
  status, who decided it and a denial's reason.
- **Accept** unbans through a normal **Unban** case by the staff member who pressed it, related to
  the ban case, so the bot's own checks (Ban Members) apply and a refused or unconfirmed unban is
  never retried (the card says so; check the ban list). The decision and unban case are saved
  together before Discord is asked. If staff already lifted the original ban, accepting closes the
  appeal without unbanning again, including if the member has rejoined. If Discord reports a
  different or unverifiable ban, check it manually; Tincazz won't lift it. Avoid replacing a ban
  while handling its appeal: Discord does not offer an atomic check-and-unban.
- **Deny** asks for an optional reason, which the user sees and the mod log records. If the ban
  was already lifted, Deny closes the appeal instead, and nobody is told.
- **Lifting the ban another way closes the appeal**: an `/unban` (or another accepted unban case),
  a timed ban ending, or an unban made directly in Discord. The card shows **Closed: the ban was
  lifted**, and the user isn't sent a decision.
- **The user is told** the decision by DM when Discord lets the bot reach them (a banned user often
  shares no server with the bot any more, so it often can't), and the card says whether the DM
  arrived. An unconfirmed unban is not announced to the user.
- **The card** updates to show the decision, who made it and when, only while its channel is
  still private. While a linked unban case is pending, its controls can still show the latest saved
  result without repeating the decision or unban. The mod log gets one line per
  decision: the unban's case card (it names the appeal), or one **Appeal denied** or **Appeal
  accepted** card when no case was made. Submitting an appeal posts nothing to the mod log.

Open appeals stay where they were posted and can still be decided after appeals are turned off or
moved to another channel. `/settings show section:Moderation` shows the channel and the open count.
If Discord refuses the first post, the user can resubmit. If delivery isn't confirmed, Tincazz
keeps the original text. Staff can use the card's controls if it arrived. After a few minutes the
user can also submit the form again to check it: if
Tincazz finds the card, it links it without posting again. If the card or its channel is confirmed
missing, Tincazz posts the saved appeal in the current staff channel. If permissions are missing,
restore **View Channel** and **Read Message History** in the original channel before retrying. If
Tincazz can't verify the original post (for example, the history is too busy to search), staff
should review it manually. Tincazz won't blindly post a second copy.

## During a raid

`/raid` holds the tools staff reach for when many unwanted accounts arrive at once. It is slash only
and needs **Manage Server**. Tincazz never starts any of it by itself: you decide when a raid is on.

**What to do, in order:**

1. **Stop new joins:** `/raid pause duration:2h`. It pauses invites and DMs between members.
2. **Quiet the channels:** `/lock` or `/slowmode` where they post.
3. **Collect the accounts.** Copy their user IDs (**User Settings > Advanced > Developer Mode**, then
   right-click > **Copy User ID**), from the channel, the member list or the
   [join and leave log](#join-and-leave-log).
4. **Ban them:** `/raid ban users:<IDs> reason:Raid delete-hours:Last 24 hours`. Read the prompt,
   then press the red button. If anti-nuke leaves you too few bans, ask the server owner or a
   [trusted](#anti-nuke) member to run it.
5. **Check:** `/raid status`, the mod log card, and the ban list if anything reads **unconfirmed**.
6. **Reopen:** `/raid resume`, `/unlock`, and the old slowmode. A pause also ends by itself.

Before you ever need it, have the owner run `/antinuke trust` for the people who would respond.

### Pause invites and DMs

`/raid pause duration:` takes 1 minute to 24 hours, Discord's own limit. `what:` picks **Invites**,
**DMs between members** or both (the default). Running it again sets a new end.

- While **invites** are paused, nobody can join with an invite. Members already here stay.
- While **DMs** are paused, members who aren't friends can't DM each other through this server.
- Neither stops anyone already here from posting in channels.

`/raid resume` ends a pause early, `what:` picks which. `/raid status` shows both pauses and their
end, when Discord last saw a raid or DM spam, and how many users you may ban with `/raid ban` right
now. Invites can also be paused without an end in **Server Settings > Invites**; `status` shows that
too, but you turn it off there.

The pause is kept by Discord, so it holds and ends even while Tincazz is offline. If Discord doesn't
confirm a change, the reply says so: look at `/raid status` before trying again. Each change posts
one mod log card naming who made it.

### Ban a list of users

`/raid ban users:` takes up to 200 user IDs or mentions, split by spaces, commas or new lines. It
needs **Ban Members** and **Manage Server**, for you and for Tincazz: Discord asks for both. A longer
list is refused, not cut. Repeats are dropped, and anything that isn't an ID or a mention is quoted
back to you. `reason:` and `delete-hours:` work as for `/ban`.

- **Every user gets the checks of `/ban`:** not you, not the owner, not Tincazz, and nobody whose role
  is at or above yours or the bot's. Users who left can be banned too. Users already banned are
  listed and left as they are.
- **You confirm first.** The prompt shows how many will be banned, who is left out and why. When you
  press the button within 2 minutes, everything is checked again. Someone who can't be banned any
  more is skipped and listed; nobody is ever added.
- **Nobody gets a DM**, so nobody gets an **Appeal** button, even with [appeals](#ban-appeals) on. A
  user you banned by mistake can only reach you outside Tincazz; lift it with `/unban`.
- **Each user gets their own ban case**, so `/history` shows it. The mod log gets one card for the
  whole list.
- **The bans are permanent.** An older [timed ban](#timed-bans) end for the same user is dropped.
- **It counts toward [anti-nuke](#anti-nuke), one per user.** A list that would reach your limit is
  refused whole. At the default of 5 actions in 60 seconds that means 4 users. The server owner and
  members trusted with `/antinuke trust` have no limit, but a trusted member's bans still alert.
- **Discord may ban only some of them.** The reply and the mod log count who was banned, who was
  refused, and who is **unconfirmed** because Discord's answer was lost. Tincazz never sends an
  unconfirmed ban again. Check the ban list, then run the command with the same list: whoever is
  banned already is left out.

If Tincazz restarts in the middle, the cases still open are marked **unconfirmed** at startup, as for
any other case.

## Join gate

The join gate is off until an admin sets it up. It has two parts, usable together or apart:

- **A Verify panel.** `/settings gate set channel:#verify role:@Member` posts a card with a
  **Verify** button in the channel. Pressing it gives the member the role, with a private reply. The
  role must be one the bot can give (below its highest role, not managed by an integration), below
  your own highest role, without moderator permissions, and not an auto-role, an always-role, the
  gamba jackpot role or on a [role panel](role-panels.md), since those would hand it out without
  verifying. Since anyone can press the
  button, "moderator permissions" is stricter here than for auto-roles. Auto-roles, always-roles and
  `/role` already refuse Manage Nicknames, Threads, Events and Expressions, Mute, Deafen and Move
  Members and View Audit Log; the verification role also may not have Create Events or Expressions,
  Priority Speaker, Pin Messages, Bypass Slowmode or the insight and monetization views, and a
  channel overwrite that allows the role any of them is refused too. Those features refuse the
  verification role in turn. The panel's channel can't be a log, honeypot, Hall of Fame, role
  panel or appeals channel, even if appeals moved but submissions are still stored there. Those settings also refuse
  the panel channel. Running `set` again with the same channel and role posts the panel again if it
  is missing; another channel moves it and deletes the old panel.
- **An account age check.** `/settings gate age days:7` kicks accounts younger than 7 days as they
  join (up to 365 days; `days:0` turns it off). Turning the kick on also needs Kick Members. They
  get a DM first saying when they can join again, except past the first 10 in a minute, so a raid
  doesn't make the bot message hundreds of strangers. `action:block` instead lets them stay and
  refuses them at the Verify button until they are old enough (it needs the panel). The button also
  refuses young accounts under `kick`, so one the kick missed (the bot was offline, or lacked **Kick
  Members**) can't verify early. Bots are never checked.

`/settings gate clear` turns both off and deletes the panel. Members keep the role. All three need
**Manage Server** and **Manage Roles**, and each change goes to the config log.

What stays the admin's job:

- **Channel permissions.** Tincazz only gives the role. Deny View Channel to `@everyone` on the
  channels (or categories) behind the gate and allow it for the role; keep the panel's channel
  visible to `@everyone`. `set` and `/settings show section:Protection` say this too.
- **Members already in the server** don't have the role. Give it with `/role add-all` (or `/role
  add` for one member) before you close the channels. `add-all` and `remove-all` first show the
  role, who they reach and the server's member count (the most that can change) and wait for you
  to confirm within 2 minutes; the mod log shows the result. If Tincazz restarts mid-run, that
  result says so with how many were changed: run the command again, and members already done are
  skipped.
- **Auto-roles and always-roles** are still given on join, before anyone verifies. Make sure none of
  them opens the gated channels; `set` and the settings section warn while any are set.

Only the current panel can verify members. On each press Tincazz rechecks the member, the role,
the bot's permissions and channel overwrites with Discord. Members still in Discord's screening
are asked to finish it first. If the role is missing, moved above the bot's or no longer safe to
give, the reply asks them to tell staff. Successful verifications are not logged. Don't give
the verification role moderator permissions or use it to grant staff-only access: Discord
permission changes and assigning a role are separate operations.

Each age kick is an automatic **Kick** case, reserved before the DM and the kick, with an ID built
from the member and the join time, so a repeated join event can't kick twice; a kick Discord refuses
or doesn't confirm is never retried. A join Discord reports without a join time is left alone
(the button still refuses the account). Kicks run one at a time per server, and each checks the
gate and the account's age again when its turn comes, so turning the age check off, or an account
coming of age during a raid, stops the kicks still waiting. It checks that the member is still
on the same join before reserving a case and again after the DM; a departure or rejoin invalidates
the old kick. The first 3 kicks in a minute
get their own case card (automatic, with the account's creation time); the rest of that minute is
summarised in one **Join gate burst** card with the accounts kicked, the kicks that failed and the
accounts left alone (no **Kick Members**, a role above the bot's, or a staff action already running
for them). While an age kick is waiting, auto-roles and always-roles wait too, even if the member
finishes screening. If Discord can't confirm the membership before any case is opened, the hourly
screening check tries the age decision again for that same join, even if screening isn't complete.
If the gate lets them stay, normal join and screening rules resume. A kicked member gets neither
role. If a kick was reserved but interrupted or unconfirmed, Tincazz never repeats it; a later
screening check after a fresh membership read can give a surviving member their join roles.

The panel is kept posted: deleted or purged, it is posted again, and it is checked at startup. If
its channel is deleted the panel turns off; if its role is deleted the panel turns off and is
removed. A `kick` age check keeps working without the panel, a `block` one is turned off with it.
Either way the config log says so. `/settings show` lists the gate under **Protection** and raises a
panel that can't work, or an age kick without **Kick Members**, on the overview.

**Message logging on a gated server.** Gated channels deny `@everyone` and let the verification role
in, so a staff role that only sees them through the verification role isn't proven to see them,
and [message logging](#message-logging-and-privacy) skips those channels. Give staff roles their own
allow overwrite for View Channel and Read Message History on the gated channels (or their synced
category); `/settings logs messages` and `/settings show` say how many channels pass. Never let the
verification role see the mod log.

## Anti-nuke

Anti-nuke is off until the **server owner or an administrator holding the server's highest role**
turns it on. It watches for one person (or bot) making
many destructive changes in a short time, the way a compromised staff account or a rogue bot wipes a
server. It warns the owner and can take away the actor's moderator roles.

`/antinuke` is its own command, hidden behind **Administrator** by default. Every subcommand checks
fresh guild and member data: the owner always has access; anyone else must hold the guild's highest
role and have Administrator. A transfer stops a restore before it gives back any more roles,
leaving the rest for authorized staff.

| Command                                          | Use it to                                                                                                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/antinuke enable [threshold] [seconds] [mode]`  | Turn it on, or change it. The default is `quarantine` at 5 actions in 60 seconds; `threshold` is 2 to 50, `seconds` 10 to 600. Values you leave out stay as they were. |
| `/antinuke disable`                              | Turn it off. Open quarantines stay until you restore them.                                                                                                             |
| `/antinuke trust user`, `/antinuke untrust user` | Make a user or bot alert-only, or let anti-nuke quarantine them again. Trusted actors still count toward the limit and trigger alerts (up to 25 can be trusted).       |
| `/antinuke status`                               | Check the bot's permissions, roles it can't quarantine, a dangerous `@everyone`, trusted IDs, open quarantines and pending role removals.                              |
| `/antinuke restore user`                         | End someone's quarantine and give back the roles it removed. Wait until a quarantine or restore already in progress finishes.                                          |

Each change goes to the config log. `/settings show` lists anti-nuke under **Protection** and raises
anything that stops it working on the overview.

**What counts.** Bans, kicks, member prunes, channel deletes and role deletes, per actor, in a
sliding window of the configured length. Each Discord audit entry counts once at the time Discord
recorded it, even if delivered more than once. One prune counts as one operation, no matter how many
members it removes. This is separate from the mod log: its rate limit never hides an action from
anti-nuke. Bans and kicks through the moderation commands, including a warning's [escalation](#warning-escalation),
count against the staff member when Discord applies the action or its outcome can't be confirmed.
They still count if Tincazz can't save that outcome locally. Each user of a
[`/raid ban`](#ban-a-list-of-users) list counts the same way, and a list that would reach the
threshold is refused before anyone is banned, in `mode:alert` too. Never counted:

- the server owner and Tincazz itself;
- anything Tincazz does on its own: lifting timed bans, join gate kicks and honeypot softbans;
- timeouts, unbans, warnings, a timeout escalation, changing when a ban ends, message deletes and
  anything else.

Counting is in memory: a restart starts every count again, and nothing is counted while the bot is
offline.

**What happens** when someone reaches the threshold, once per person per window:

- **`quarantine`** (the default): Tincazz removes the person's roles that carry moderator permissions
  (Administrator, Manage Server, Manage Roles, Manage Channels, Ban Members, Kick Members, Manage
  Messages, Mention Everyone, Manage Webhooks, Moderate Members), but only those below its own
  highest role and not managed by an integration. It saves the roles first, then removes them one at
  a time; a removal Discord doesn't confirm is never sent again, and the alert says to check it. While
  quarantined, their staff actions through Tincazz are refused: moderation, `/raid` (all but
  `status`), `/role`, `/settings`,
  `/setup`, `/eco`, `/giveaway` (all but `entrants`, `info` and `list`), `/tickets` (all but
  `panel list` and `question list`), the staff side of `/ticket` and a ticket's buttons (claiming,
  unclaiming, adding, removing, renaming, and closing someone else's ticket; they can still open a
  ticket and close their own) and every `/antinuke` subcommand but `status` and restoring
  themselves (reading cases, `/settings show` and `/settings giveaways blocked` still work; a bulk
  role run they started stops, and so does a Confirm prompt they had open).
  Only the owner or a highest-role administrator can restore them. Auto-roles and always-roles
  never give those roles back, even if they rejoin.
- **`alert`**: nothing is changed. Use it to try anti-nuke out before trusting it with roles.
  Trusted users and bots are always alert-only, even in `quarantine` mode. Adding trust does not
  lift a quarantine that already started; use `/antinuke restore` for that.

If you turn quarantine off during a response, it stops sending role removals; use `/antinuke
restore` to end any quarantine that already started. If a quarantine or restore is already making
role changes for the member, Tincazz sends an alert without starting a new quarantine.

**Raid response can trigger anti-nuke.** The default of 5 actions in 60 seconds can quarantine a
non-owner admin responding to a raid. Consider `mode:alert` while tuning the limit, or use
`/antinuke trust` for responders or bots you rely on. [During a raid](#during-a-raid) has the steps.

Either way an alert goes to the mod log (straight away, past its rate limit) and is DMed to the
owner, so it arrives even without a mod log. It names who did what, the roles removed, and what
Tincazz couldn't do, with what you must do instead:

- a role at or above the bot's highest role: remove it from them yourself, and move the bot's role
  above your staff roles;
- a role an integration manages (another bot's own role): only kicking that bot or removing the
  integration takes it away;
- Manage Roles missing: remove the roles yourself;
- `@everyone` with moderator permissions: anyone can do this, so take those permissions away from
  `@everyone` in Server Settings > Roles.

**Protection alerts.** While online with anti-nuke enabled, Tincazz alerts the mod log and the owner
if it loses effective View Audit Log or Manage Roles, loses one of its own roles, or more moderator
roles move out of its reach. If Discord reports that Tincazz was removed or the server was deleted,
it tries to DM the last known owner; a temporary Discord outage isn't a removal. Changes made while
the bot is offline or the server is unavailable cannot be monitored.

While a quarantine is open, Tincazz warns the mod log and owner if Discord's audit log reports a
held-back role was given back, including by a role command through Tincazz. This needs **View Audit
Log**. It doesn't remove the role again on its own; check the actor recorded by Discord. If the
member then reaches the threshold again, a role whose removal Discord confirmed is taken again, and
restoring still gives it back. `/antinuke restore` does not trigger this warning.

**Restore.** `/antinuke restore user` ends a quarantine and gives back only roles that Tincazz
removed or may have removed, that still exist, that the member doesn't already have and that it
can still give. It does not give back roles merely planned for removal or roles from an older
quarantine where it can't tell whether it attempted the removal.
`/antinuke status` flags unfinished removals from an interrupted quarantine or a failed save so you
can check the member first. The restore reply lists the roles given back, already held, and
skipped (with the reason), with the moderator permissions each role grants **now**. Restoring
starts the member's count again and goes to the mod log.

**Restoring yourself.** The server's highest administrator can end their own quarantine with
`/antinuke restore` on themselves. The roles the quarantine took still count towards being the
highest; bots' own roles, and roles only bots hold, don't. If it took your Administrator, Discord
hides `/antinuke`: send `?antinuke restore` in any channel Tincazz can read and write in instead.
Everyone else needs the owner or a highest-role administrator. Someone who leaves or is kicked loses
this, even if they rejoin. If a role that makes them the highest administrator can't be given back,
the quarantine stays so they can try again.

The owner gets a DM each time, because this means a quarantine does not hold a compromised highest
administrator: give that role to as few people as possible, protect those accounts with 2FA, and
kick or ban one you no longer trust (removing their roles is not enough while a quarantine is open).

**What it doesn't do.** Deleted channels and roles are not recreated, banned members are not
unbanned, and the server owner is never counted. A person whose staff roles sit above the bot, or
a bot whose power comes from its integration role, can only be reported. Keep the bot's role high,
staff permissions minimal and `/antinuke status` free of warnings.

## Permissions

Every permission the bot uses, with its invite link and what each one is for, is in the README's
[Add it to your server](../README.md#add-it-to-your-server); **More options** in
`/setup` shows which ones it lacks. This table is what each moderation action needs, from staff and
from the bot.

| Action                                 | Staff permission                                                   | Bot permission                                                                         |
| -------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Warn, revoke a warning, add a note     | A server moderation permission                                     | No Discord member mutation                                                             |
| Timeout or remove a timeout            | Moderate Members                                                   | Moderate Members                                                                       |
| Kick                                   | Kick Members                                                       | Kick Members                                                                           |
| Ban or unban                           | Ban Members                                                        | Ban Members                                                                            |
| Lift a timed ban when it ends          | (set by the ban)                                                   | Ban Members                                                                            |
| Escalate a warning                     | The escalated action's permission, and a role above the member     | The escalated action's permission, and a role above the member                         |
| Notice a timed ban changed by hand     | None                                                               | View Audit Log                                                                         |
| Review cases                           | A server moderation permission                                     | No additional permission                                                               |
| Correct a case's reason                | The case's action permission; its moderator or Manage Server       | No additional permission                                                               |
| Purge                                  | Manage Messages, View Channel, Read Message History in the channel | Manage Messages, View Channel, Read Message History in the channel                     |
| Pause or resume invites and DMs        | Manage Server                                                      | Manage Server                                                                          |
| Ban a list of users                    | Ban Members and Manage Server                                      | Ban Members and Manage Server                                                          |
| Slowmode                               | Manage Channels, View Channel in the channel                       | Manage Channels in the channel                                                         |
| Lock or unlock                         | Manage Roles, View Channel in the channel                          | Manage Roles in the channel                                                            |
| Configure routes, message logging, DMs | Manage Server                                                      | View Channel and Send Messages in destinations                                         |
| Configure warning escalation           | Manage Server                                                      | None                                                                                   |
| Log external kicks, bans, and timeouts | Configure a mod destination                                        | View Audit Log                                                                         |
| Log native AutoMod actions             | Configure a mod destination and Discord AutoMod rules              | Manage Server to receive AutoMod events                                                |
| Name who deleted a message             | Configure message logging                                          | View Audit Log (without it, cards leave the deleter out)                               |
| Alert on a deleted log channel message | None (automatic)                                                   | None; View Audit Log names the deleter                                                 |
| Configure ban appeals                  | Manage Server                                                      | View Channel, Send Messages and Read Message History in a channel @everyone can't read |
| Appeal a ban                           | None (the banned user, from their ban DM)                          | Ban Members, to check that they are still banned                                       |
| Accept or deny an appeal               | Ban Members, not quarantined                                       | Ban Members to unban                                                                   |
| Configure the join gate                | Manage Server and Manage Roles                                     | View Channel and Send Messages in the panel's channel                                  |
| Give the verification role             | None (any member presses Verify)                                   | Manage Roles, and a role above the verification role                                   |
| Turn on the age kick                   | Manage Server, Manage Roles and Kick Members                       | Kick Members                                                                           |
| Kick young accounts on join            | (set by `/settings gate age`)                                      | Kick Members, and a role above the member                                              |
| Set the honeypot channel               | Manage Server and Ban Members                                      | Ban Members, View Channel, Send Messages and Manage Messages in the channel            |
| Rename the honeypot or rotate its name | Manage Server, and Manage Channels in the channel                  | View Channel and Manage Channels in the channel                                        |
| Configure anti-nuke                    | Owner or highest-role Administrator, not quarantined               | None                                                                                   |
| Count actions made outside Tincazz     | (set by `/antinuke enable`)                                        | View Audit Log                                                                         |
| Quarantine, and restore                | (set by `/antinuke enable`; restore needs the same access)         | Manage Roles, and a role above the roles it removes or gives back                      |

A server moderation permission is one of **Manage Messages**, **Kick Members**, **Ban Members**,
or **Moderate Members**, granted at the server level.

Discord hides each top-level command by default from members who lack its staff permission:
**Manage Messages** for warnings, notes, warning revocation, cases, case edits and history;
**Kick Members** for `/kick`; **Ban Members** for `/ban` and `/unban`; **Moderate Members** for `/timeout` and
`/untimeout`; **Manage Messages** for `/purge`; **Manage Channels** for `/slowmode`; **Manage
Roles** for `/lock` and `/unlock`; and **Manage Server** for `/raid`. The **Mod history** menu uses **Manage Messages**.

Warnings, notes, warning revocation and case views actually accept any server moderation permission
at runtime, so an admin can allow roles with only Kick Members, Ban Members or Moderate Members under
**Server Settings > Integrations > Tincazz**. Integration settings control visibility and access;
they never replace the runtime permission and hierarchy checks in the table above. Prefix commands
use those same runtime checks.

Discord also limits which permission bits a bot can edit: it can only deny one it has itself. The
invite link grants the posting and thread permissions a lock denies; if a lock is refused despite
Manage Roles, check that the bot still has them.

Use only the permissions you need, not Administrator. Keep the bot's highest role above the members
it may moderate, and below roles it shouldn't be able to affect. Staff cannot use the bot to bypass
their own hierarchy. The owner cannot be moderated. Discord also prevents timeouts on administrators.

Discord AutoMod provides moderation signals; Tincazz never forwards its matched text. Discord sends
one event per action of a rule (block the message, send an alert, time out), so the bot collects them
for a moment and posts one card per trigger, titled with the rule's name (fetched once and kept for 10
minutes; the rule ID is shown if it can't be read). If Discord
also records an AutoMod timeout as a member update in its audit log, Tincazz waits for the AutoMod
card before skipping the audit card for the same member. They must arrive within 10 seconds, the
timeouts must end at the same time (within 5 seconds), and the executor must not be a moderator.
Discord only gives the executor's user ID. A cached person other than the member always gets their
own card, while an uncached executor is judged by timing alone. If the audit entry arrives first,
it can get its own card. If the AutoMod card isn't delivered, the audit card can still be sent
without the rule or source channel.

## Message logging and privacy

Message edit and delete logs are **off** until an admin sets `/settings logs messages`:

- **Deleted messages, without text** (`metadata`): log deletions whose author is known, without message text or files.
  Edits and deletions of uncached messages, which would only show IDs, are not logged. Bulk deletions
  are still summarized.
- **Edits and deletions, with text** (`content`): log text and attachment changes. Removed words
  are struck through and added words underlined. Edit and delete cards keep links from the original
  text and attach the full text when the excerpt is shortened. Available uploads are copied into
  the log, with supported images shown on the card and spoilers still hidden. The bot needs
  **Attach Files** in the mod log channel. Edit and delete cards link to the message context.
  **Get User ID** privately shows the author's ID to the staff member who presses it.
- Tincazz remembers the newest 100 messages of each channel for a day after they were sent or last
  edited. An edit is logged only while the message is remembered, since the log needs its text from
  before the edit. A recent message can still be logged if Discord.js drops it from its cache.
  Tincazz keeps bounded snapshots and copies eligible uploaded files in memory for up to 24 hours. A log post can carry
  up to 10 files and 8 MiB total. A restart, a busy server, or an expired Discord attachment can
  make evidence unavailable. A single deletion with an unknown author is skipped.
- With **View Audit Log**, a delete card also names the moderator who deleted someone else's
  message (**Deleted by**), matched conservatively by action, channel, author and time about 2
  seconds after the delete. An audit record never names more deletions than it covers, so a
  member deleting their own message just after a moderator did isn't blamed on the moderator.
  A card without **Deleted by** can still be a moderator's deletion: Discord's audit entry can be
  missing, late or ambiguous, and Tincazz leaves the deleter unnamed rather than guess. That
  includes several deletes of one member's messages in a channel within about 2 seconds when the
  audit entry covers fewer of them: one may be the member's own, which Discord never records,
  and nothing says which, so none of them is named.
- **Off**: do not create message-event logs. Existing log posts are not deleted.

Separately, deleting one or more messages from any configured log channel sends a DM to every
current human administrator and the server owner, even when message logging is off. The alert
shows the server, the log route and channel, the deletion time, the deleted content and original
author when cached, and the deleter when a matching Discord audit entry identifies them. The
deleted content is shown as typed in a code block, so its formatting, mentions and links never
render as part of the alert; a long text is cut, never the rest of the card. It ends with an
**Open log channel** link and shows no message ID. Audit entries do not contain a message
ID, so Tincazz matches conservatively by action, channel, author and time (a bulk deletion also by
its message count); ambiguous or unavailable evidence is reported as **Unknown**, never guessed.
Bulk deletions produce one alert per recipient, listing the count and the first five messages.

The first deletion alerts at once. Deletions in the same server during the next 30 seconds,
single or bulk, are collected into one summary DM per recipient, and as long as they go on, another
follows every 30 seconds. Every deleted message is counted. A summary shows the count since the
last alert and since the first, the time span, each log channel with its count and link, the
original authors (up to 10 by name, the rest counted) and the text of up to three messages. Its
**Audit log shows deletions by** line names who the audit log records deleting in those channels
since the first alert; it does not say which deletion was whose. Counts waiting for a summary are
lost if Tincazz restarts.

The bot needs **View Audit Log** to identify the deleter, and recipients
must allow direct messages. These alerts are a tamper warning, not a complete evidence archive.

Use a staff-only log channel. A message or AutoMod event is logged only when everyone who can see
the mod log channel could already see the source channel and read its history, judged from the
channels' current permissions the same way as the [Hall of Fame](halloffame.md):

- every role or member that can view the mod log channel must be able to view and read the history
  of the source on its own (Administrator roles are left out, since they see everything);
- every role or member the source denies View Channel or Read Message History must be denied View
  Channel on the mod log channel too (a history deny there wouldn't hide new cards);
- when the source denies a role, every role the mod log channel allows by overwrite must be allowed
  View Channel and Read Message History on the source.

On a gated server, how you grant staff access matters:

- If `@everyone` simply lacks View Channel at the server level (no channel overwrite hides the
  sources), giving the staff role View Channel and Read Message History at the server level is
  enough.
- If the sources hide themselves with a View Channel deny for `@everyone` on the channel (or its
  category) and let a Member role back in, a server-level grant does not help: Discord applies the
  `@everyone` channel deny on top of it, so the staff role can't open the channel on its own. Give the
  staff role an allow overwrite for View Channel and Read Message History on each source, or on its
  category when the channels are synced with it (a category overwrite does nothing for a channel that
  isn't synced).

A staff role that only sees a channel through another role, such as a Member role, isn't proven to,
so nothing from that channel is logged. When roles or overwrites can't be read, nothing is logged.
Logging also skips private threads, spoiler channels, voice and stage text chats, forum posts and
the log channels themselves, and never copies from an age-restricted source to a non-age-restricted
destination. Only text and announcement channels and their public threads are supported.
Message edits need a known text or attachment change. Discord's automatic link preview updates
are skipped. Bulk deletions get one summary, with a transcript and available files in content mode.
Messages the bot deletes itself (a purge, a
`/ban` with `delete-hours`, a honeypot softban's wipe, its own honeypot card) are not logged;
a ban Discord refuses wipes nothing, so later deletes by that user are logged as usual;
for a ban's wipe that works when the author is known. A bulk deletion summary can count deletes
with unknown authors. To avoid flooding Discord during a burst,
some events can be skipped. Do not use these logs as a complete evidence archive.

External staff actions are capped too: past 30 per server in 30 seconds, further audit log cards are
dropped without notice. AutoMod cards have their own allowance of 20 per server in 30 seconds, so a
burst of message events can't crowd them out (or the other way round). Each server also has only a
few cards waiting on Discord at once, so one busy server can't make another server's cards drop.
AutoMod cards are counted against their allowance as soon as the trigger arrives, then collected and
sent one after another, so a burst of triggers is not dropped while their cards wait. Each card
keeps the time and the place in line of its first trigger, even when another rule's name is known
sooner, so the cards read in the order AutoMod acted.
Before each message or AutoMod card is sent, Tincazz checks that the source is still readable by
the intended mod log audience and that the log has not moved. It drops the card if it can't verify
the permissions.
In a raid or nuke, Discord's own audit log is the complete record.

## Join and leave log

`/settings logs joins enabled:true` (**Manage Server**, off by default) posts joins and leaves to the
mod log:

- **A join** shows the account's age (younger than 7 days is marked as new) and how many earlier
  cases the member has here. Imported Dyno cases are not counted.
- **A leave** shows how long they were a member, or says it is unknown when the bot had not seen
  them since it started. It comes about 5 seconds after they left.
- Bots are marked as bots.

A kick or a ban is not reported twice. When Tincazz removed the member (a command, a warning
escalation, the join gate or the honeypot), or the audit log says someone else did, their own card is
the only one. Tincazz works this out from what it already knows and never asks Discord, so:

- without **View Audit Log**, or when Discord sends the audit entry more than 5 seconds late, a kick
  or ban made outside Tincazz also shows as a leave;
- a member prune shows as leaves;
- in a burst of kicks by someone else, a removal whose audit log card was dropped (see the cap above)
  is not shown as a leave either.

In a raid, each server gets 5 cards a minute, joins and leaves together. The rest of that minute is
one summary: how many joined and left, the first 10 of each, and how many are bots, new accounts or
have earlier cases. At a normal restart, held leaves and an open summary are posted first. Joins and
leaves while the bot is offline are not logged.

## Replacing a moderation bot

1. Use the [live test checklist](moderation-live-test.md) in a private server before switching
   enforcement over. In particular, verify the staff role hierarchy and check that restricted
   messages never appear in a wider log channel.
2. Keep [Discord AutoMod](https://support.discord.com/hc/en-us/articles/4421269296535-AutoMod-FAQ)
   enabled for spam, mention and keyword rules. Set up [raid alerts and Security Actions](https://support.discord.com/hc/en-us/articles/17439993574167-Activity-Alerts-Security-Actions)
   too. Tincazz can [pause invites and DMs](#pause-invites-and-dms) when staff ask, but it does not
   manage AutoMod rules or react to a raid by itself.
3. Inventory your Dyno workflows (especially timed bans, appeals, automatic warning escalation and
   open cases) before disabling Dyno. Tincazz has [timed bans](#timed-bans): bans Dyno set to
   expire keep Dyno's timer, so let them run out under Dyno or ban them again here with a
   `duration` (Tincazz then lifts them, and the reply says it took over a permanent ban). It also
   has [warning escalation](#warning-escalation): recreate each Dyno warning punishment with
   `/settings escalation add`, and turn Dyno's off at the same time so one warning isn't punished
   twice. Tincazz counts only warnings given through `/warn`, so a member's Dyno warnings don't
   count toward its rules. Finish any open Dyno appeals there; Dyno bans do not get a Tincazz
   Appeal button. [Import supported cases](#import-dyno-history) for reference only; this does not
   transfer timers, active warnings, or appeals. Keep the original log available to staff.
   Avoid running two bots that enforce the same rule.
4. [Anti-nuke](#anti-nuke) counts bans, kicks, prunes, channel deletes and role deletes per actor.
   In quarantine mode it removes manageable moderator roles from untrusted actors over the
   limit. It does not recreate deleted channels or roles, back up the server, lock it down, or
   act on roles above its own. Compare it with what
   [Wick or a similar bot](https://docs.wickbot.com/intro/features/) does before removing it.
   Trust your other moderation bots (`/antinuke trust`) to keep alerts without quarantining
   them. Run in `mode:alert` for a while and check those alerts. At the default five actions
   in sixty seconds, a non-owner admin responding to a raid can also trigger quarantine. Make
   sure `/antinuke status` says protection is effective (View Audit Log, Manage Roles, and the bot's
   role above every staff role). Don't let two bots quarantine the same people: turn the other
   bot's anti-nuke off once you switch to `quarantine`.
5. Tincazz also has a [join gate](#join-gate): a Verify button that gives a role and an account age
   check that kicks or refuses young accounts. It has no captcha, no per-member verification
   timeout and no automatic raid lockdown, so compare it with what your gate does. Move one server at a time:
   turn the other bot's verification off as you run `/settings gate set`, reuse its verified role
   (or give the new one to everyone with `/role add-all` before closing the channels), and don't
   let two bots kick on account age at once.
6. The [honeypot](honeypot.md) softbans (bans and unbans at once) and never makes a case. If
   another bot watches a honeypot channel, don't point both at the same channel.
7. A manual moderation suite, a honeypot, and native raid controls do not replace server backups.
   Test any future handover in alert-only mode before replacing security enforcement.
