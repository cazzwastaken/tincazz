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

Type `/help` (or `?help`) in Discord for a paged guide with the live numbers.

**Games** (rules and payouts in [docs/games.md](docs/games.md))

- `/gamba`: slot-style spins with no cooldown, a progressive pot and a jackpot role
- `/coinflip`: flip against the bot, challenge a member (also right-click them > Apps > Coinflip challenge) or open a flip anyone can take
- `/dice`: call two dice (drawn as pictures) for high, low, seven, doubles or an exact total, then Roll again, Double or Change call

**Images**

- `/bubble`: put a speech bubble on an image, GIF, avatar or a whole message (reply to it, paste
  its link, or right-click > Apps > Bubble message)
- `/caption`: add a white caption bar above an image, GIF, avatar or a whole message (reply to it,
  paste its link, or right-click > Apps > Caption message)
- `/quote` or `?quote`: turn a member's message into a mock inspirational quote GIF with their
  avatar and name (reply to it, paste its link, or right-click > Apps > Quote message). Pick one of
  8 themes (`?quote sunset`), restyle it with its buttons, or add `chain` to quote the replies that
  led to it as one conversation card. Only messages people wrote (not bots or webhooks) with text
  can be quoted; images in them are left out. See [quotes](docs/quotes.md).
- `/greentext`, `?greentext` or `?gt`: make an anonymous 4chan-style post as a downloadable GIF.
  Use your avatar or supply an image. Reply to a message or right-click it > Apps > Greentext message
  to use its text and image (or its author's avatar). The slash command and menu work with User Install.
- `/gif` or `?gif`: convert an uploaded or linked image to a downloadable GIF. You can also
  reply to an image with `?gif`, or right-click a message > Apps > Convert to GIF.
- `/avatar`, `?avatar` or `?av`: get a user's avatar as a GIF you can save, animated if the avatar
  is (name them, reply to their message, or right-click them > Apps > Avatar).
- `/effect` or `?effect <name> [value]` (every effect is also its own prefix command, e.g.
  `?deepfry`): apply an effect to an image, GIF or avatar: filters (deepfry, jpeg, pixelate,
  blur, sharpen, vignette, dither, glitch), mirrors and flips (haah, woow, hflip...), colour
  (`?tint blue`, `?hue 90`, posterize, rainbow), shape (circle, uncaption, `?rotate -90`, stretch,
  squish, `?tile 4`), warps (swirl, bulge, implode, explode, magik, wave, ripple, with a
  strength: `?swirl 10`), motion (spin, shake, zoom, bounce, slide, fade) and, for GIFs only, timing
  (reverse, speed, slow, freeze, boomerang, jumble). `/effect` autocompletes the effect and its
  value; `/help effects` lists them all and [docs/effects.md](docs/effects.md) describes each.
- `/motivate` or `?motivate [link] <top> | <bottom>`: make a demotivational poster from an image.
- `/meme` or `?meme [link] <top> | <bottom>`: put white outlined meme text at the top and bottom.
- `/petpet`, `?petpet`, `?pet` or `?pat`: pet an avatar or image with a drawn hand, as a GIF (also
  right-click a user > Apps > Pet).
- Avatar templates, all drawn from scratch (see [avatar templates](docs/templates.md)):
  `/triggered` (a shaking red TRIGGERED GIF), `/wanted` (a parchment poster with a bounty),
  `/jail` (behind steel bars), `/rip` (a headstone with an epitaph), `/watermark` (text-only
  parody watermarks: ifunny, hypercam, bandicam, shutterstock, imgflip, each also a `?` command)
  and `/frame` (a gilded painting, a pinned polaroid or a retro TV). Each also has a `?` form.

**Social** (see [social](docs/social.md))

- `/ship`, `?ship @user [@user]` or right-click a user > Apps > Ship: a love percentage, a couple
  name and a verdict on a card with both avatars. A pair always gets the same result.
- `/act <action> user` or `?hug @user` (each action is its own prefix command, or reply to someone
  with it): a short animated GIF of your two avatars. Actions: hug, cuddle, kiss, slap, punch,
  bonk, poke, highfive, bite and tickle. Counted per server ("That's 12 hugs from A to B");
  `/act stats` shows the counts between two people.
- Where AI chat is on, `@Tincazz pet ...` (or any image command after a mention) is a question for
  AI chat; use the `?` prefix or the slash command for the image.

**Economy**

- `/balance`, `/daily`, `/collect`, `/bailout`: earn and check your coins, plus a little for chatting
- `/coins history`: privately see your latest 10 coin changes in this server
- `/stats` and `/leaderboard`: profiles and top-10 boards (right-click a user > Apps > Balance or Stats for theirs)
- `/eco`: staff with Manage Server give or take coins (logged to the economy log)

**Server tools**

- Staff can warn, time out, kick or ban members with `/warn`, `/timeout`, `/kick` and `/ban` (the
  member gets a DM with the reason unless staff or the server turn it off), ban for a set time
  (`/ban duration:7d`, lifted by Tincazz when it ends), set warnings to time out, kick or ban
  automatically at a given count (`/settings escalation add`), reverse a warning with
  `/revoke-warning`, keep internal notes with `/note`, review private case history with
  `/case` and `/history` (also from right-click a user > Apps > Mod history), and use `/purge`,
  `/slowmode`, `/lock` and `/unlock` to moderate a channel. Every one of them also works as a
  `?` command (`?warn`, `?kick`, `?purge`, and so on). Configure separate moderation, configuration,
  and economy logs, with opt-in message edit and delete logs. See [moderation](docs/moderation.md).
- `/settings import dyno` previews or imports supported legacy Dyno moderation cases without
  replaying them. Staff need access to the original channel to see them in case history.
  See [import Dyno history](docs/moderation.md#import-dyno-history).
- Staff can host timed reaction giveaways with `/giveaway create`. Cancel a pending draw with `/giveaway cancel`. Use `/giveaway list` to find draws in channels you can read. See [giveaways](docs/giveaways.md).
- Reminders: `/remind set in:2h text:stretch` (also `?remind 2h stretch`, and a "Remind me" message context
  menu) posts it in the channel or DMs you, once or repeating, with snooze buttons. Channel reminders are
  recorded in the server's mod log. See [reminders](docs/reminders.md).
- Hall of Fame: when enough different people react to a message (5 by default), Tincazz posts it in
  a channel of your choice as a card with the author, the text, pictures (uploaded ones are copied, linked ones are shown through Discord's proxy) and a link back,
  with an icon that grows with the count. Messages from bots, apps and webhooks (including this bot's
  own giveaways and cards) are never inducted, and bot reactions never count. Staff set it up
  with `/settings halloffame`. See [Hall of Fame](docs/halloffame.md).
- AI chat: @-mention the bot with a question (`@Tincazz what's a pointer?`) and it replies with a
  short LLM answer (the question is sent to a third-party AI provider). Replying to its answer
  continues the conversation with the earlier turns; a reply must land within 6 hours of the one
  before it. `/explain` asks about a message, and every answer has
  Regenerate and Shorter buttons. Each server's staff set how it behaves with
  `/settings aichat prompt`, and can let it read recent channel messages for questions about the
  conversation (`/settings aichat context`). A bypass role (`/settings aichat bypass`) gets answers
  in every channel when it is limited to a few. It looks at attached pictures and reads attached
  text and code files (never archives or documents). Bare questions about
  current versions or named sources can be web-searched first when a search key is set. Off
  until `REFUSELESS_API_KEY` is set and a server turns it on with `/settings aichat` (until then a
  mention gets a short, self-deleting reply saying so). A daily USD
  budget, a per-user cooldown and a global rate limit keep the cost bounded. See
  [AI chat](docs/ai-chat.md).
- `/setup`: a private guided setup for staff with Manage Server. Set log channels and message
  logging, then review optional features and the bot permissions they need. See [server setup](docs/moderation.md#guided-server-setup).
- `/settings logs messages`: opt in to message logs with text, original links and available files
  from edits and deletions. See [message logging](docs/moderation.md#message-logging-and-privacy).
- `/settings`: three log channels, join roles, the jackpot role, which channels the games may be played in, the honeypot, the join gate, ban appeals and the Hall of Fame (`/settings show` also lists anti-nuke)
- `/settings alwaysrole add`: give a role to current and future human members after membership
  screening and restore it when removed. Adding requires Manage Server and Manage Roles. Staff
  with Manage Server can use `/settings alwaysrole remove` to stop enforcement and leave existing
  assignments in place. `/settings show` lists the roles and any assignment warnings.
- `/role add` and `/role remove`: staff with Manage Roles can change one member's roles. Use
  `/role add-all` or `/role remove-all` for humans (the default), bots or both. The mod log records
  changes and bulk results. Auto-roles, always-roles, the jackpot role and bulk changes are
  limited to roles without moderator permissions: the moderation permissions, plus Manage
  Nicknames, Threads, Events and Expressions, Mute, Deafen and Move Members, and View Audit Log.
  `/role add` and `remove` need you to hold any of those the role grants.
- Honeypot channel: `/settings honeypot set` (Manage Server and Ban Members) catches compromised accounts spamming every channel. The bot attempts a DM card before softbanning and wiping the last hour of messages server-wide, including accounts that post through a user-installed app. Staff (Manage Messages or Administrator) and the server owner get a card explaining why they weren't kicked and a 🍯 reaction if Discord allows it. Other bots are ignored. The warning card counts the kicks and shows the last one, and `/settings honeypot rename` or `rotate` gives the channel a new name from a list, now or daily or weekly. See [honeypot](docs/honeypot.md).
- Join gate: `/settings gate set` posts a panel whose **Verify** button gives a role (you hide the
  other channels from `@everyone` and allow that role), and `/settings gate age` kicks accounts
  younger than a number of days as they join, with a DM, or refuses them at the button (the button
  refuses young accounts under either action). Kicks are automatic cases; a raid is summarised in the
  mod log. See [the join gate](docs/moderation.md#join-gate).
- Ban appeals: `/settings appeals set` picks a staff-only channel. Every ban DM then carries an
  **Appeal** button; the banned user appeals each ban once from the DM, and staff with Ban Members
  accept (a normal unban case) or deny it from the card, first decision wins. The user is told the
  decision by DM when the bot can still reach them. See [ban appeals](docs/moderation.md#ban-appeals).
- Anti-nuke: the server owner or an administrator holding its highest role turns it on with
  `/antinuke enable`. Bans, kicks, member prunes, and channel and role deletes count. By default,
  5 actions in 60 seconds can quarantine even a non-owner
  admin responding to a raid. The owner and mod log get an alert; `mode:alert` or `/antinuke trust`
  alerts without quarantine. While online, Tincazz also warns if its protection is weakened or
  someone gives back a held-back role. See [anti-nuke](docs/moderation.md#anti-nuke).
- Most commands also work with the `?` prefix, such as `?gamba 100` or `?caption hello`

## Server install or user app

Tincazz can be added to a server or to your own Discord account.

| Install                                                      | What works                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server** (`bot` and `applications.commands` scopes)        | Everything: games, coins, stats, giveaways, Hall of Fame, honeypot, join gate, `/settings`, the image commands and the `?` prefix                                                                                                                                                                                                                                                                               |
| **User app** (`applications.commands` scope on your account) | `/avatar`, `/bubble`, `/caption`, `/effect`, `/gif`, `/greentext`, `/meme`, `/motivate`, `/petpet`, `/quote`, `/ship`, `/act`, `/triggered`, `/wanted`, `/jail`, `/rip`, `/watermark`, `/frame`, `/help`, `/ping` and the Avatar, Bubble message, Caption message, Convert to GIF, Greentext message, Pet, Quote message and Ship menus, in the bot's DMs, other DMs and group DMs, and servers without the bot |

- Server features need the bot itself in the server. A server that added the app with only
  `applications.commands` gets a private reply asking an admin to add Tincazz.
- Where the bot is not present, the right-click menus work but `message:<link>` cannot read the
  message, `/avatar` shows the account avatar rather than a server avatar, and there are no `?`
  commands.

### Your server's data

Each server has its own coins, settings and history. When the bot is removed from a server, that
data is kept for 30 days and then deleted, after Discord confirms the bot is no longer there (if
the bot is removed from every server it answers for while it cannot tell, it still drains that
data after at most a week once it can see the cache is normal again, so nothing is kept forever by
accident). Add the bot back within the 30 days to keep it. A departed member's own coins and stats
are deleted the same way, 30 days after they leave. AI chat memory is dropped after 6 hours, and
its daily spending record after 2 days. The operator's own database backups rotate out on their own
schedule (the newest 7 daily copies, and a pre-migration copy for at most a week) and are not
otherwise touched.

## Add it to your server

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. On the **Bot** tab, copy the token and enable the **Message Content** and **Server Members**
   privileged intents. The bot cannot log in without Server Members.
   For the user app, also enable **User Install** on the **Installation** tab with the
   `applications.commands` scope. The Guild Install scopes stay `bot` and `applications.commands`.
3. Invite it with the `bot` and `applications.commands` scopes and these permissions:
   - **View Channels**, **Send Messages**, **Attach Files**, **Add Reactions** and **Read Message
     History** for its cards, the Hall of Fame and the log channels (giveaways need Add Reactions to post their
     entry reaction);
   - **Manage Roles** for the jackpot role, auto-roles, always-roles, the join gate's verification
     role, `/role`, `/lock` and anti-nuke's quarantine;
   - for the moderation suite: **Ban Members** (`/ban` and `/unban`, lifting timed bans, ban
     escalation, accepted ban appeals, the honeypot), **Kick Members** (`/kick`, kick escalation, the join gate's age kick), **Moderate
     Members** (`/timeout` and `/untimeout`, timeout escalation), **Manage
     Messages** (`/purge`, the honeypot), **Manage Channels** (`/slowmode`, renaming the honeypot),
     **View Audit Log** (cards for kicks, bans and timeouts made outside Tincazz, noticing a
     timed ban lifted or replaced by hand, anti-nuke, and naming the moderator on a delete card
     when someone else's message was deleted; a delete card without **Deleted by** can still be a
     moderator's, since audit entries can be missing or late) and **Manage
     Server** (only to receive AutoMod events for the mod log).

   Leave out the ones for features you won't use; `/settings show` lists the server-level
   moderation permissions it is missing.
   Keep its highest role above the jackpot, auto-roles, always-roles, the verification role and roles managed with `/role`. The `bot` scope is required for every
   server feature. See [moderation permissions](docs/moderation.md#permissions) for staff tools.
4. With Manage Server, run `/setup`. Start by setting log destinations (one staff-only channel
   for all logs, or a separate channel for each), then choose whether to log message edits or
   deletions. The optional pages show what is already set and which commands and bot permissions
   you need. Run `/settings show` any time for more detail.
5. Optional: upload the gamba reel emojis, once per application, on the Developer Portal's
   **Emojis** tab, named `gamba4head`, `gambaCry`, `gambaGrr`, `gambaNails`, `gambaRaa`,
   `gambaSpooked`, `python` and `cpp` (case is ignored). Restart the bot afterwards. Any that are
   missing show as ordinary Unicode emojis and are listed in a startup warning.

## Run it yourself

Needs Node.js 24+ and [pnpm](https://pnpm.io).

```sh
pnpm install
cp .env.example .env   # set DISCORD_TOKEN (and DEV_GUILD_ID for instant slash commands)
pnpm dev
```

Leave `DEV_GUILD_ID` empty in production so commands register globally. Set it to a test server's ID
only while developing.

For Docker, a VPS and automatic deploys, see [docs/deploy.md](docs/deploy.md).

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request,
and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately through
[GitHub's private vulnerability reporting](https://github.com/cazzwastaken/tincazz/security/advisories/new),
not in public issues.

## License

Released under the [GNU General Public License v3.0](LICENSE) (GPL-3.0-only).
