# Privacy

What Tincazz stores and where it sends things, as the code in this repository does it. Tincazz is
software that anyone can run. **The operator** (whoever runs the bot you are using) holds its
database and logs and is responsible for them; the project's authors receive none of that data from
a bot someone else runs. An operator may also have changed the code.

Self-hosting? This describes your instance. Publish it (or your own version) for your users, say
how to reach you, and add anything your situation or the law where you are requires.

## What the bot can see

In a server it is in, Discord sends the bot the messages in channels it can view (the Message
Content intent), member joins and leaves and the member list (Server Members), reactions, and
moderation events. Most of it is looked at and dropped. What is kept is listed below.

## What is stored in the database

Mostly Discord IDs (server, channel, message, role, user), numbers and timestamps (UTC). Text
written by people is stored only where marked.

| What                         | Contents                                                                                                                                                                      | Why                                   | Kept                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- |
| Coins and games              | Balance, daily streak and claim times, every coin change (which staff member made it, if any, and their **note**), spins, dice rolls, coinflips, per-player totals, the pot   | The economy, history and leaderboards | While in the server, 30 days after leaving (below); history less, see "When data is deleted" |
| Shop                         | Whether you hold a streak freeze; cosmetics and roles bought, price, when, role end                                                                                           | The shop                              | As above                                                                                     |
| Social counts                | Who did which `/act` to whom, how often                                                                                                                                       | `/act stats`                          | As above                                                                                     |
| Server settings              | Channels, roles, thresholds, the prefix, **staff's AI chat instructions**, warning rules, users staff blocked from giveaways or trusted in anti-nuke, the text of role panels | Configuration                         | Until changed, or the server's data is deleted                                               |
| Moderation cases             | Target, moderator, action, **reason**, time, outcome; **corrections of the reason**, who made them and when; imported Dyno history                                            | Case history                          | Until the server's data is deleted                                                           |
| Ban appeals                  | **The appeal text**, the decision, who decided and **the reason given**                                                                                                       | One appeal per ban                    | Until the server's data is deleted                                                           |
| Timed bans, locks, anti-nuke | User and role IDs, expiry, the ban reason, earlier channel permissions                                                                                                        | To lift, unlock or restore            | Until done or undone, or the server's data is deleted                                        |
| Join screening               | User ID and join time of a member who still needs roles                                                                                                                       | Auto-roles after screening            | Until the roles are given or the member leaves                                               |
| Tickets                      | Opener, claimer, closer, times, **intake form answers**, **close reason**; panel and question text, who made a panel                                                          | Running tickets                       | Answers 30 days after closing; the rest until the server's data is deleted. No messages      |
| Giveaways                    | **Prize and description**, host, winners; entries with the member's join date                                                                                                 | Running, drawing and rerolling        | Entries 30 days after the end; the giveaway and winners until the server's data is deleted   |
| Hall of Fame                 | IDs of the inducted message, its channel and author, reaction count                                                                                                           | One post per message                  | Until the server's data is deleted (some are removed earlier with their channel or message)  |
| Reminders                    | Owner, **reminder text**, a message link, where and when (the daily card's **Remind me** saves the server's name and your streak in the text)                                 | Delivering it                         | Until cancelled; delivered or failed ones 7 days                                             |
| AI chat memory               | **Your question and the answer**, with up to 400 characters of a message you replied to, and the asker's ID                                                                   | So a reply continues the conversation | 6 hours                                                                                      |
| AI chat budget               | Money spent per day, no people or servers                                                                                                                                     | The daily cap                         | About 2 days                                                                                 |

Images, attachments, ticket messages and ordinary channel messages are not stored in the database.

A DM reminder belongs to you, not to a server, so it stays when a server's data is deleted. A
reminder set with the user app is stored the same way.

## Kept only in memory

Lost on restart, never written to disk by the bot:

- A copy of the text and attachment details of recent messages, from every server the bot is in,
  for up to 24 hours (at most 10,000 messages), **whether or not message logging is on**: it is what
  lets an edit or deletion be logged, and admins be told what was deleted from a log channel. The
  uploaded files themselves are copied only where message logging with content is on.
- The Discord library's own cache: up to 100 recent messages per channel, each dropped a day after
  it was sent or last edited (checked hourly), when newer ones replace it, or when the bot restarts.
- A message picked with "Caption message" while it waits for its text (15 minutes).
- Deletions from log channels waiting for a summary alert: counts, authors and a few messages' text.
- The member list of a server where AI chat may look up the server, for 5 minutes after a question
  needed it.
- Cooldowns, rate limits and anti-nuke counts.
- Images being processed.

## What is posted back into Discord

Some features copy content to another place in Discord, where it stays until someone deletes it
there, whatever the bot's database does:

- **Logs**: moderation, settings and coin events in the channels staff pick. Message logs, when on,
  post the removed or edited text and files to the mod log, only to an audience that could already
  read the source ([details](moderation.md#message-logging-and-privacy)).
  The join and leave log, when on, posts the ID of whoever joins or leaves, their account's age, how
  many cases they have and how long they were a member ([details](moderation.md#join-and-leave-log)).
  Nothing of it is stored in the database.
- **Log channel alerts**: deleting messages from a log channel DMs the server's admins and owner
  the deleted content, its author and who deleted it when known (bursts are summarised).
- **Tickets**: on closing, a transcript with everything said in the ticket goes to the transcript
  channel (when set) and by DM to the member who opened it, staff messages included
  ([details](tickets.md#closing-and-transcripts)). The operator's database does not keep it.
- **Hall of Fame**: a copy of the message's text and pictures, with its author.

## What leaves Discord

- **AI chat** (only where the operator set an API key and a server turned it on) sends to a
  third-party AI provider (Refuseless) your question; earlier turns of the conversation; the
  server, channel, your display name and user ID and the time; the server's instructions; the
  message you replied to or ran `/explain` on, with its author, even if someone else wrote it; text
  files and pictures attached to either; if the server enabled it, the 25 messages before a
  question about the conversation, written by other members; and, if the server enabled server
  lookups, what the model looked up to answer: facts about the server, its roles and channels, and
  the names, IDs, roles, join and account dates and coin and game stats of other members. Warnings,
  timeouts, bans and staff notes are never looked up. Lookup results are not stored, but the answer
  is, for 6 hours; the member list is kept in memory for 5 minutes. The provider's own terms decide
  what it does with them. See [AI chat](ai-chat.md#server-lookups).
- **Web search** (when the operator set it up): search queries, which may come from your question
  or the conversation, go to the operator's SearXNG instance, which asks public search engines from
  the server's address. Pages linked in a question or found by the search are opened from that
  address, so those sites see it.
- **Image commands** download the picture you point at from Discord, Tenor, Giphy or Klipy.

The bot has no analytics or advertising and publishes no web page or API.

## Using it as a user app

In DMs, group chats and servers without the bot, the image commands work on what you pick: the
picture or the message is read, the result posted, and nothing about it is saved in the database
(`/act` counts are not kept there either). `/remind` stores your reminder as above. `/privacy export`
works there too.

## Operator logs and backups

- The bot writes errors and events to its container log. They can contain server, channel and user
  IDs. Tokens are masked and Discord request bodies removed; AI chat logs neither questions nor
  answers. The provided Compose file keeps 3 files of 10 MB.
- The bot snapshots the database daily (the newest 7 kept) and before migrations (kept at most 7
  days, while the daily job runs). Deleted data can remain in them until they rotate out. Copies an
  operator makes elsewhere last as long as the operator keeps them
  ([backups](deploy.md#backups)).

## When data is deleted

- **Old history** is deleted daily, even while you stay: spins, dice rolls and coinflips after 90
  days, coin changes after a year. Your newest 1,000 chat rewards there can stay longer, because
  giveaway loyalty bonuses count them. Balances and totals stay.
- **You leave a server**: about 30 days later your wallet, coin history, game records, coinflips
  and social counts there are deleted. Other records that name you stay as long as the table above
  says: moderation cases, timed bans, appeals, tickets, giveaways, blocks from giveaways, Hall of
  Fame records, anti-nuke's trusted users and quarantines, and your reminders. So does what you did
  as staff: cases you made, tickets you claimed or closed, appeals you decided, ticket panels you
  made, and coins you gave or took, which stay in the other member's coin history for up to a year.
- **The bot is removed from a server**: that server's data is deleted 30 days after the bot records
  it, once Discord confirms it is gone. A removal the bot missed while offline can take longer to
  be recorded ([details](deploy.md#troubleshooting)). Adding it back within the 30 days keeps the
  data. Messages already in Discord stay.

## What you can delete yourself

- `/remind cancel` deletes a reminder.
- Deleting your question to the AI deletes its stored turn and the bot's answer. Turns expire after
  6 hours anyway.
- Messages the bot posted or DMed can be deleted in Discord by whoever Discord lets.

## Getting a copy

`/privacy export` gives you a JSON file with what the database holds about you in every server, in a
reply only you can see. It works in any server and in DMs, once every 10 minutes. The
`readme` at the start of the file explains each part.

- **Other people are left out.** You see `staff`, `other member` or a count instead of who it was.
- **Moderation cases** show the action, dates and number. The reason, the moderator
  and any internal notes staff keep are left out: ask that server's staff.
- **What you did as staff**, and a server's anti-nuke records, are left out.
- **Your shop purchases** are there: a streak freeze, cosmetics and roles.
- **AI chat** leaves out what your question quoted from a message you replied to. An answer is given
  as the bot wrote it.
- A large file is compressed (`.json.gz`). If it is still too large, the oldest entries of the long
  lists (coin changes, spins, rolls, coinflips) are left out and the end of the file says so: ask the
  operator for the rest.
- What the bot keeps only in memory, posted in Discord, logged or backed up is not in it.

The bot does not keep the file.

## Asking for deletion

There is no command that erases everything about one person. Ask the operator of the bot you use;
they would have to do it by hand in the database. For server records (cases, tickets, Hall of Fame
posts), ask that server's staff too.

To reach the operator of the instance run by this project, open a
[GitHub issue](https://github.com/cazzwastaken/tincazz/issues) saying only that you have a privacy
request, and arrange a private way to continue. **Issues are public: do not post user or server
IDs, names, screenshots or message contents there.**
