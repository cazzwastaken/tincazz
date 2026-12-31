# Tincazz

A Discord bot for any server: games, coins, image tricks and server tools. The image commands also
work as a user app, in DMs and in servers that have not added the bot.

[![CI](https://github.com/cazzwastaken/tincazz/actions/workflows/ci.yml/badge.svg)](https://github.com/cazzwastaken/tincazz/actions/workflows/ci.yml)
[![Publish image](https://github.com/cazzwastaken/tincazz/actions/workflows/docker.yml/badge.svg)](https://github.com/cazzwastaken/tincazz/actions/workflows/docker.yml)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
![Node.js 24+](https://img.shields.io/badge/node-24%2B-5FA04E?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![discord.js](https://img.shields.io/badge/discord.js-5865F2?logo=discord&logoColor=white)
![Sapphire](https://img.shields.io/badge/Sapphire-framework-2f6fd1)

## What it does

Type `/help` (or `?help`) in Discord for a paged guide with the live numbers. Most commands also
work with the `?` prefix, such as `?gamba 100` or `?caption hello`. Staff can pick another prefix
for their server with `/settings prefix set` (`/help` always shows the one in use).

### Games

Rules and payouts: [games](docs/games.md).

- `/gamba`: slot-style spins with no cooldown, a progressive pot and a jackpot role.
- `/coinflip`: flip against the bot, challenge a member (also right-click them > Apps > Coinflip
  challenge) or open a flip anyone can take.
- `/dice`: call two dice (drawn as pictures) for high, low, seven, doubles or an exact total, then
  Roll again, Double or Change call.

### Coins and stats

- `/balance`, `/daily`, `/collect`, `/bailout`: earn and check your coins, plus a little for
  chatting. Also `?balance` / `?bal`, `?daily`, `?collect` and `?bailout`. The daily card has
  **Collect** and **Remind me** buttons.
- `/shop` (or `?shop`): spend coins on a streak freeze, which saves your daily streak when you miss
  a day, on accent colours, titles and badges for your `/balance` and `/stats`, and on the roles
  staff sell. See [the shop](docs/games.md#shop).
- `/coins history`: privately see your latest 10 coin changes in this server.
- `/stats` and `/leaderboard`: profiles and top-10 boards (right-click a user > Apps > Balance or
  Stats for theirs). Also `?stats` / `?rank` / `?profile` and `?top` / `?lb` / `?leaderboard`
  (`?top dice`).
- `/eco give` and `/eco take`: staff with Manage Server change a member's coins (logged to the
  economy log).

### Images

These take GIF, PNG, JPEG, WebP and AVIF images (AVIF still only).

- `/bubble`: put a speech bubble on an image, GIF, avatar or a whole message (reply to it, paste
  its link, or right-click > Apps > Bubble message).
- `/caption`: add a white caption bar above an image, GIF, avatar or a whole message (reply to it,
  paste its link, or right-click > Apps > Caption message).
- `/quote`: turn a member's message into a mock inspirational quote GIF with their avatar and name
  (reply to it, paste its link, or right-click > Apps > Quote message), in one of 9 themes, with
  restyle buttons, or with the replies that led to it as one conversation card. See
  [quotes](docs/quotes.md).
- `/greentext` (also `?gt`): an anonymous 4chan-style post as a GIF, from your avatar, an image, or
  a message's text and image (right-click > Apps > Greentext message).
- `/gif`: convert an image to a GIF you can save (also right-click a message > Apps > Convert to
  GIF).
- `/avatar` (also `?av`): a user's avatar as a GIF, animated if the avatar is (also right-click a
  user > Apps > Avatar).
- `/effect` (or `?<effect>`, e.g. `?deepfry`): one of the filter, mirror, colour, shape, warp
  (`?swirl 10`, `?magik`), motion, overlay (`?boom`, an explosion reveal) and GIF timing effects. `/effect` autocompletes the effect and
  its value; see [effects](docs/effects.md).
- `/pipe` (also `?pipe`, `?chain`): up to 5 effects chained in one image, each changing what the
  one before made (`?pipe deepfry > swirl 5 > speed`); `/pipe` completes the last effect as you
  type. See [effects](docs/effects.md#pipe).
- `/motivate` and `/meme` (`?meme [link] <top> | <bottom>`): a demotivational poster, or white
  outlined meme text at the top and bottom.
- `/petpet` (also `?pet`, `?pat`): pet an avatar or image with the classic petpet hand (also
  right-click a user > Apps > Pet). `/hand` (`?hand`) pats with a cartoon hand instead.

### Avatar templates

Drawn from scratch around an avatar or picture; see [avatar templates](docs/templates.md).

- `/triggered`: a shaking red TRIGGERED GIF.
- `/wanted`: a parchment poster with a name and a bounty.
- `/jail`: behind steel bars.
- `/rip`: a headstone with the years and an epitaph.
- `/watermark`: text-only parody watermarks (ifunny, hypercam, bandicam, shutterstock, imgflip,
  each also a `?` command).
- `/frame`: a gilded painting, a pinned polaroid or a retro TV, with a caption.

### Social

Two-person GIFs and cards; see [social](docs/social.md).

- `/ship` (also right-click a user > Apps > Ship): a love percentage, a couple name and a verdict on
  a card with both avatars. A pair always gets the same result.
- `/act <action> user` or `?hug @user` (hug, cuddle, kiss, slap, punch, bonk, poke, highfive, bite
  and tickle): a short animated GIF of your two avatars, counted per server ("That's 12 hugs from A
  to B"); `/act stats` shows the counts between two people.

Where AI chat is on, a mention followed by an image, template or social command (`@Tincazz pet
...`) is a question for AI chat; use the `?` prefix or the slash command for the image.

### Community

- Giveaways: members enter with a button and get a private checklist when a rule keeps them out.
  Staff run `/giveaway create` with up to 25 winners, role, account age, server time and booster
  rules, bonus entries for roles, an optional loyalty bonus (better odds for long-time, active
  members), claim windows with automatic redraws, coin prizes, winner roles,
  a scheduled start or a repeat, or `/giveaway drop` for first-come prizes; then end, cancel,
  edit, reroll (never the same winner twice) and manage entrants. Every winner is re-checked at the
  draw, and the ended card shows a fingerprint of the entries. `/settings giveaways` sets a
  manager role, a ping role, winner DMs, the loyalty default and a blocklist. See [giveaways](docs/giveaways.md).
- Hall of Fame: when enough different people react to a message (5 by default), Tincazz posts it
  in a channel of your choice as a card with the author, the text, pictures and a link back, with
  an icon that grows with the count. Only messages from the channels and categories staff allow
  are inducted. Messages from bots, apps and webhooks are never inducted, and bot reactions never
  count. Set it up with `/settings halloffame` (`set` for the hall, `allow` for its sources). See
  [Hall of Fame](docs/halloffame.md).
- Reminders: `/remind set in:2h text:stretch` (also `?remind 2h stretch`, and the "Remind me"
  message menu) reminds you in the channel or by DM, once or repeating, with snooze buttons.
  Channel reminders are recorded in the server's mod log. See [reminders](docs/reminders.md).
- Your data: `/privacy export` privately sends you a file with what the bot stores about you, in
  every server. See [privacy](docs/privacy.md#getting-a-copy).

### AI chat

@-mention the bot with a question (`@Tincazz what's a pointer?`) for a short LLM answer from a
third-party AI provider. Reply to an answer to follow up (within 6 hours), use `/explain` on a
message, and use the Regenerate and Shorter buttons. It looks at attached pictures and reads
attached text and code files, and can search the web first when a search key is set. Each
server's staff shape it with `/settings aichat` (instructions, channels, a bypass role, reading
recent messages, looking up the server's members, roles, channels and coin stats). It is off until
`REFUSELESS_API_KEY` is set and a server turns it on; a daily USD budget, a per-user cooldown and a
global rate limit keep the cost bounded. See [AI chat](docs/ai-chat.md).

### Server setup

- `/setup`: a private guided setup for staff with Manage Server. Its first page turns on AI chat,
  staff logs and the join and deleted message logs in one press, and can create a private log
  channel. **More options** shows the bot permissions Tincazz is missing and where its role sits,
  then sets log channels and message logging, shows the optional features and the bot permissions they need, turns on ban appeals and
  creates a ticket panel right in the card, and ends with a summary of what is on and what needs
  attention. A server that adds Tincazz gets a welcome card with a menu and
  buttons that open it. See
  [server setup](docs/moderation.md#guided-server-setup).
- `/settings`: the server's command prefix (`prefix set|clear`), three log channels (mod, config, economy), opt-in
  [message logs](docs/moderation.md#message-logging-and-privacy) of edits and deletions, join
  roles, the jackpot role, the channels games may be played in, AI chat, the Hall of Fame, the
  honeypot, the join gate and ban appeals. `/settings show` lists everything, anti-nuke, role panels
  and tickets included, with any problems first.
- `/settings autorole add` gives new members or new bots a role when they join.
- `/settings alwaysrole add`: give a role to current and future human members after membership
  screening and restore it when removed (Manage Server and Manage Roles); `remove` stops
  enforcement and leaves existing assignments in place.
- `/settings shop add`: sell a role for coins in `/shop`, for good or for a limited time (Manage
  Server and Manage Roles). See [selling roles](docs/games.md#for-staff-selling-roles).
- `/role add` and `/role remove` change one member's roles, and `/role add-all` or `remove-all`
  change everyone's (humans by default, bots or both) after you confirm, for staff with Manage
  Roles. The mod log records changes and bulk results; a bulk run cut off by a restart says so
  there, and you run the command again to finish it. Auto-roles, always-roles, the jackpot role and bulk changes are
  limited to roles without moderator permissions: the moderation permissions, plus Manage
  Nicknames, Threads, Events and Expressions, Mute, Deafen and Move Members, and View Audit Log.
  `/role add` and `remove` need you to hold any of those the role grants. See [roles](docs/roles.md).

### Role panels

Members pick their own roles from a message; see [role panels](docs/role-panels.md).

- `/rolepanels panel create channel:#roles title:Colours` posts a panel (Manage Server and Manage
  Roles), and `/rolepanels role add` puts up to 25 roles on it, as buttons or a menu, any number per
  member or only one. A role with moderator permissions is never given, also when it got them later.

### Support tickets

Private conversations between a member and the staff; see [tickets](docs/tickets.md).

- `/tickets setup channel:#support staff-role:@Staff` turns them on in one step: a panel whose
  button opens a private thread (or, with `mode:`, a private channel) that only the member and that
  role see. `/tickets` (Manage Server) adds panels with buttons or a menu, ticket types with their
  own staff roles, welcome text and intake questions, a staff-only transcript channel, a per-member
  limit and auto-close for quiet tickets.
- `/ticket` inside a ticket: staff claim, add or remove a member, rename it, and staff or the member
  close it. A closed ticket leaves a text transcript in the transcript channel and in a DM to the
  member who opened it; a thread is locked and archived, a channel deleted.

### Moderation

Staff tools, logs and protection; see [moderation](docs/moderation.md).

- Staff commands: `/warn`, `/timeout`, `/kick` and `/ban` (the member gets a DM with the reason
  unless staff or the server turn it off), timed bans (`/ban duration:7d`, lifted by Tincazz),
  warnings that time out, kick or ban at a given count (`/settings escalation add`),
  `/revoke-warning`, internal notes with `/note`, private case history with `/case` and `/history`
  (also right-click a user > Apps > Mod history), `/edit-case` to correct a case's reason, and
  `/purge` (the newest messages, or `until` a given one), `/slowmode`, `/lock` and `/unlock` for channels. Every one also works as a `?` command (`?warn`, `?purge`, and so on).
- [Raid tools](docs/moderation.md#during-a-raid): `/raid pause` stops invites, DMs between members or
  both for up to 24 hours, `/raid resume` ends that early and `/raid status` shows it. `/raid ban`
  bans up to 200 pasted user IDs at once after you confirm, with a case for each, within your
  anti-nuke limit. Staff run them; nothing starts by itself.
- [Join and leave log](docs/moderation.md#join-and-leave-log): `/settings logs joins` posts who joins
  (account age, earlier cases) and who leaves to the mod log. Kicks and bans aren't reported twice,
  and a raid becomes one summary.
- [Dyno import](docs/moderation.md#import-dyno-history): `/settings import dyno` previews or
  imports supported legacy Dyno cases without replaying them. Staff need access to the original
  channel to see them in case history.
- [Ban appeals](docs/moderation.md#ban-appeals): `/settings appeals set` picks a staff-only
  channel. Every ban DM then carries an **Appeal** button; the banned user appeals each ban once,
  staff with Ban Members accept (a normal unban case) or deny it, first decision wins, and the user
  is told by DM when the bot can still reach them.
- [Join gate](docs/moderation.md#join-gate): `/settings gate set` posts a panel whose **Verify**
  button gives a role (you hide the other channels from `@everyone` and allow that role), and
  `/settings gate age` kicks accounts younger than a number of days as they join, with a DM, or
  refuses them at the button. Kicks are automatic cases; a raid is summarised in the mod log.
- [Honeypot](docs/honeypot.md): `/settings honeypot set` (Manage Server and Ban Members) picks a
  channel nobody should post in. Whoever posts there, including through a user-installed app, gets
  a DM and a softban that wipes their last hour of messages; staff and the owner only get a DM and
  a 🍯 reaction, and other bots are ignored. The warning card counts the kicks, and `/settings
  honeypot rename` or `rotate` gives the channel a new name from a list, now or daily or weekly.
- [Anti-nuke](docs/moderation.md#anti-nuke): the server owner or an administrator holding its
  highest role turns it on with `/antinuke enable`. Bans, kicks, member prunes, and channel and
  role deletes count; by default 5 actions in 60 seconds can quarantine even a non-owner admin
  responding to a raid. The owner and mod log get an alert; `mode:alert` or `/antinuke trust`
  alerts without quarantine. While online, Tincazz also warns if its protection is weakened or
  someone gives back a held-back role.

## Server install or user app

Tincazz can be added to a server or to your own Discord account.

| Install                                                      | What works                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server** (`bot` and `applications.commands` scopes)        | Everything: games, coins, stats, giveaways, Hall of Fame, tickets, moderation, honeypot, join gate, `/setup`, `/settings`, the image commands and the `?` prefix                                                                                                                                                                                                                                                                                                    |
| **User app** (`applications.commands` scope on your account) | `/avatar`, `/bubble`, `/caption`, `/effect`, `/pipe`, `/gif`, `/greentext`, `/meme`, `/motivate`, `/petpet`, `/hand`, `/quote`, `/ship`, `/act`, `/triggered`, `/wanted`, `/jail`, `/rip`, `/watermark`, `/frame`, `/help`, `/ping`, `/privacy`, `/remind` and the Avatar, Bubble message, Caption message, Convert to GIF, Greentext message, Pet, Quote message, Remind me and Ship menus, in the bot's DMs, other DMs and group DMs, and servers without the bot |

- Server features need the bot itself in the server. A server that added the app with only
  `applications.commands` gets a private reply asking an admin to add Tincazz.
- Where the bot is not present, the right-click menus work but `message:<link>` cannot read the
  message, `/avatar` shows the account avatar rather than a server avatar, and there are no `?`
  commands.

### Your server's data

Each server has its own coins, settings and history. When the bot is removed from a server, that
data is kept for 30 days and then deleted, after Discord confirms the bot is no longer there. A
removal the bot missed while offline is recorded at the next daily check, or after a week when so
many servers look missing at once that it could be a fault. Add the bot back within the 30 days to
keep the data. A departed member's own coins and stats
are deleted the same way, 30 days after they leave. AI chat memory is dropped after 6 hours, and
its daily spending record after 2 days. The operator's own database backups rotate out on their own
schedule (the newest 7 daily copies, and a pre-migration copy for at most a week) and are not
otherwise touched. See [privacy](docs/privacy.md) and [terms of use](docs/terms.md).

## Add it to your server

For a server admin adding a Tincazz someone already runs. To run your own, start with
[Run it yourself](#run-it-yourself).

1. **Invite it** with **Manage Server**, using the invite link of whoever runs it:

   ```text
   https://discord.com/oauth2/authorize?client_id=<application ID>&scope=bot+applications.commands&permissions=1494917180662
   ```

   It adds the bot (the `bot` scope, needed for every server feature) and its slash commands
   (`applications.commands`), with permission integer `1494917180662`: exactly these.

   | Permission                   | Used for                                                                                                                                                                                  |
   | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | **View Channels**            | Seeing channels: `?` commands, logs, panels and everything else it posts                                                                                                                  |
   | **Send Messages**            | Replies, logs, panels, giveaways, the Hall of Fame and AI chat answers                                                                                                                    |
   | **Send Messages in Threads** | The same in threads and tickets; `/lock` denies it                                                                                                                                        |
   | **Embed Links**              | AI chat answers (plain text without it)                                                                                                                                                   |
   | **Attach Files**             | Image results, Hall of Fame copies, uploads in message logs, ticket transcripts                                                                                                           |
   | **Add Reactions**            | The honeypot's 🍯 for staff, AI chat's busy reaction                                                                                                                                      |
   | **Read Message History**     | Replying to messages, `/purge`, message logs, the Hall of Fame and giveaways                                                                                                              |
   | **Manage Roles**             | The jackpot role, auto-roles, always-roles, the join gate's verification role, role panels, giveaway winner roles, shop roles, `/role`, `/lock` and `/unlock`, and anti-nuke's quarantine |
   | **Ban Members**              | `/ban` and `/unban`, `/raid ban`, timed bans, ban escalation, accepted ban appeals, honeypot softbans                                                                                     |
   | **Kick Members**             | `/kick`, kick escalation, the join gate's age kick                                                                                                                                        |
   | **Moderate Members**         | `/timeout` and `/untimeout`, timeout escalation (Timeout Members in Discord's role settings)                                                                                              |
   | **Manage Messages**          | `/purge` and the honeypot                                                                                                                                                                 |
   | **Manage Channels**          | `/slowmode`, renaming the honeypot, ticket channels                                                                                                                                       |
   | **Manage Threads**           | Locking and archiving ticket threads                                                                                                                                                      |
   | **Create Public Threads**    | Only so `/lock` can deny it                                                                                                                                                               |
   | **Create Private Threads**   | Ticket threads; `/lock` denies it                                                                                                                                                         |
   | **View Audit Log**           | Mod log cards for kicks, bans and timeouts made outside Tincazz, naming who deleted a message, noticing a timed ban lifted by hand, and anti-nuke                                         |
   | **Manage Server**            | `/raid` (pausing invites and DMs, and banning a list of users), and receiving AutoMod events for the mod log                                                                              |

   Untick the ones for features you won't use. Discord only lets a bot deny a permission in a
   channel (as `/lock` does) when it has that permission itself.

2. **Run `/setup`** with Manage Server. When Tincazz joins, it posts a welcome in the
   server's system channel with buttons that open it (or DMs the owner when it can't post there).
   Its first page turns on AI chat and staff logs in one press. **More options** shows any
   permission the bot is missing, then sets the log destinations (one staff-only
   channel for all logs, or one per log) and message logging, shows the optional features with the
   command for each (ban appeals and a ticket panel can be turned on in the card), and ends with a
   summary of what is on and what needs attention. See
   [server setup](docs/moderation.md#guided-server-setup).
3. **Optional:** keep Tincazz's highest role above the roles it gives or removes: the jackpot
   role, auto-roles, always-roles, the verification role, roles on role panels, roles you change
   with `/role`, and staff roles anti-nuke may quarantine. Run `/settings show` any time for every setting and problem, and
   see [moderation permissions](docs/moderation.md#permissions) for what each staff tool needs.

## Run it yourself

Needs Node.js 24+ and [pnpm](https://pnpm.io).

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. On the **Bot** tab, copy the token and enable the **Message Content** and **Server Members**
   privileged intents. The bot cannot log in without Server Members. For the user app, also
   enable **User Install** on the **Installation** tab with the `applications.commands` scope. The
   Guild Install scopes stay `bot` and `applications.commands`.
3. Run it:

   ```sh
   pnpm install
   cp .env.example .env   # set DISCORD_TOKEN (and DEV_GUILD_ID for instant slash commands)
   pnpm dev
   ```

   Leave `DEV_GUILD_ID` empty in production so commands register globally. Set it to a test
   server's ID only while developing.

4. Invite it with the link in [Add it to your server](#add-it-to-your-server), with the
   **Application ID** from the portal's **General Information** tab, then follow the steps there.
5. Optional: upload the gamba reel emojis, once per application, on the Developer Portal's
   **Emojis** tab, named `gamba4head`, `gambaCry`, `gambaGrr`, `gambaNails`, `gambaRaa`,
   `gambaSpooked`, `python` and `cpp` (case is ignored). Restart the bot afterwards. Any that are
   missing show as ordinary Unicode emojis and are listed in a startup warning.

For Docker, a VPS and automatic deploys, see [docs/deploy.md](docs/deploy.md).

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request
([decisions](docs/decisions.md) lists what was already decided against), and follow the
[Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately through
[GitHub's private vulnerability reporting](https://github.com/cazzwastaken/tincazz/security/advisories/new),
not in public issues.

## License

Released under the [GNU General Public License v3.0](LICENSE) (GPL-3.0-only).
[Privacy](docs/privacy.md) · [Terms of use](docs/terms.md)
