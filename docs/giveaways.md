# Giveaways

Staff post a giveaway card in a channel; members press **Enter** on it, and when it ends Tincazz
draws the winners at random, re-checking each one, and announces them under the card. A **drop**
is the fast variant: the first people to press **Grab it** win. Prizes can be anything the host
hands out by hand, server coins paid automatically, a winner role, or a mix.

- [For members](#for-members)
- [For staff](#for-staff)
- [Commands](#commands)
- [Server settings](#server-settings)
- [Logs](#logs)
- [Limits](#limits)
- [Permissions the bot needs](#permissions-the-bot-needs)
- [Fairness and the draw fingerprint](#fairness-and-the-draw-fingerprint)
- [What is intentionally missing](#what-is-intentionally-missing)
- [Upgrading from reaction giveaways](#upgrading-from-reaction-giveaways)
- [Troubleshooting](#troubleshooting)

## For members

### Entering

Press **🎉 Enter** on the giveaway card. The button shows how many people have entered. Every
answer is private (only you see it):

| Answer                    | What it means                                                                 |
| ------------------------- | ----------------------------------------------------------------------------- |
| **You're in!**            | You entered. It shows your entries, when the draw is, and a **Leave** button. |
| **You're already in**     | You entered before. It shows your entries and a **Leave** button.             |
| **You can't enter yet**   | A checklist of every rule, ✅ met or ❌ not, so you see everything at once.   |
| **This giveaway is full** | It reached 50,000 entrants.                                                   |
| **Time's up**             | The giveaway is ending; the winners are being drawn.                          |

The two other buttons on the card work for everyone:

- **👥 Entrants**: a private, paged list of who entered (10 per page, in entry order, nobody is
  pinged), with your place highlighted.
- **ℹ️ Details**: the rules, your own checklist, your entries and your odds right now (about
  1 in N), and how many people and entries there are.

### Why you can't enter

| Checklist line                                             | Why                                                         | Can you fix it?                      |
| ---------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------ |
| You're hosting / sponsoring this giveaway                  | The host and the sponsor can never enter their own giveaway | No                                   |
| Bots can't enter giveaways                                 | Bots and apps are always excluded                           | No                                   |
| You're on this server's giveaway blocklist                 | Staff blocked you from every giveaway here                  | Ask staff                            |
| Members with @Role can't enter this giveaway               | You hold one of the giveaway's blocked roles                | No (a bypass role does not help)     |
| You need the @Role role / one of these roles / these roles | The giveaway requires roles you don't have                  | Get the role, then press Enter again |
| Your account must be at least … old: you can enter in …    | Your Discord account is too new                             | Wait until the time shown            |
| You must have been in the server for at least …            | You joined the server too recently                          | Wait until the time shown            |
| Only server boosters can enter                             | The giveaway is for boosters                                | Boost, then press Enter again        |

A giveaway can name **bypass roles**: holding one skips the required roles, the ages and the
boosters rule. It never skips an exclusion (host, sponsor, bots, the blocklist, blocked roles).

### Bonus entries

A giveaway can give some roles extra entries, listed on the card under **Bonus entries** (for
example `@Booster +2, @Patron +5`). You get 1 entry plus the bonus of every bonus role you hold, at
most 25 extra in all. More entries mean better odds, never a guaranteed win. Your entries are
counted when you enter: if you get a bonus role later, press **Leave** and **Enter** again to
count it.

### Loyalty bonus

A giveaway can have a **loyalty bonus** (its card says so): members who have been around longer and
chat more get better odds. Everyone keeps their normal entries, so anyone who enters can win. The
bonus adds up to 2 entries, in three parts:

| Part                          | Adds up to | Full when                                                                           |
| ----------------------------- | ---------- | ----------------------------------------------------------------------------------- |
| Time in the server            | +0.80      | You have been here for a year                                                       |
| Messages sent over time       | +0.60      | You have sent 1,000 counted messages                                                |
| Messages during this giveaway | +0.60      | You have sent about 1 counted message per hour it runs (at least 5, never above 50) |

Each part grows evenly up to its limit. Someone brand new who never chats has 1 entry; the most
loyal, active member has 3, so three times the weight in the draw. Entries from
[bonus roles](#bonus-entries) come on top.

- At most one message a minute counts, the same ones that earn chat coins. Commands, bots and the
  honeypot channel don't count, so flooding the chat gains nothing.
- The bonus is worked out at the draw, so you can keep earning it after you enter. It stops at the
  giveaway's end. **Enter** and **Details** show your bonus so far.
- Leaving the server restarts your time in it. Your counted messages are deleted when you stay away
  for 30 days.

### Leaving

Press **Leave** on the private "You're in" answer. Dismissed it? Press **Enter** again: the
"You're already in" answer has a **Leave** button too. You can leave until the giveaway ends, and
enter again while it runs. You can't leave a drop: a grabbed spot is final.

Leaving the server also takes you out of its running giveaways. Someone who left is never drawn,
even if they come back before the draw without entering again. That holds when they left while
Tincazz was offline too: press **Enter** again after coming back.

### Winning and claiming

When the giveaway ends, Tincazz edits the card to list the winners and replies to it with an
announcement that pings only the winners, with a **Jump to giveaway** button. Some servers also
DM winners (best effort: closed DMs get nothing). What each place says about your prize:

| Prize         | The card                                                  | The announcement                                                  | The DM                                                     |
| ------------- | --------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------- |
| Coins         | Each winner got N coins                                   | The coins are already in each winner's balance                    | The coins were added to your balance there                 |
| Claim window  | Your claim deadline next to your name, and a Claim prompt | Press **🏆 Claim** before the deadline, with the **Claim** button | Press Claim under the announcement before your deadline    |
| Anything else | Contact the host to get your prize                        | Contact the host to get your prize                                | Contact the host (by name) in the server to get your prize |

- **Coins** show in `/coins history` as "Giveaway prize".
- **Claiming**: only winners can press Claim. Claiming answers "Prize claimed" and tells you to
  contact the host to get your prize. If your deadline passes, your place is drawn again
  and goes to someone else, except in the final round (after 3 redraws, rerolls included): its
  winners get no deadline, since nothing could replace them.
- **A winner role**, if the giveaway has one, is given to you just before the announcement. No
  message mentions it; you just get the role.

## For staff

### Who can host and manage giveaways

| Who                                    | Needs                                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Staff                                  | **Manage Messages** at the server level, and **View Channel** plus **Manage Messages** in the giveaway's channel |
| Members with the giveaway manager role | **View Channel** and **Send Messages** in the giveaway's channel (set the role with `/settings giveaways set`)   |
| A coin prize                           | Also **Manage Server**, as `/eco give` does (also to raise the winners of a coin giveaway)                       |
| Pinging a role that isn't mentionable  | Also **Mention Everyone** in the channel, and the bot needs it too (see [Pings](#pings-the-winner-role-and-dms)) |
| A winner role                          | Also **Manage Roles**, and the role must sit below your highest role (the server owner excepted)                 |

The same check applies to every `/giveaway` subcommand except `list`, which anyone can use. The
`id` autocomplete only offers giveaways you may manage, in channels you pass the check for, and a
member who is not giveaway staff learns nothing about which giveaway numbers exist. A member
quarantined by [anti-nuke](moderation.md) can't create or change giveaways (`entrants`, `info` and
`list` still work).

### How a giveaway runs

1. `/giveaway create` (or `drop`) checks every option and queues the giveaway. A scheduled one
   (`start-in`) waits.
2. Tincazz posts a short setup note in the channel (which carries the role ping, if any), then
   edits it into the card. The duration starts when the card appears.
3. While it runs, the card's **Entrants** count refreshes a few seconds after people enter or leave (less often
   on an old post: see [Troubleshooting](#troubleshooting)).
4. At the end (or after `/giveaway end`), Tincazz draws the winners, records them, pays any coin
   prize, edits the card, gives the winner role, posts the announcement, then sends winner DMs.
   A repeating giveaway queues its next run.

Each step is recorded as it happens, so a restart, a crash or a Discord outage resumes where it
stopped without posting, pinging, paying or DMing twice. If Tincazz loses access to the channel it
retries, starting after five minutes and backing off to one hour; restore its permissions there
to resume. Deleting the card before the draw ends the giveaway for good, with no winners.

### The draw

Winners are drawn at random with each entrant weighted by their entries, never the same person
twice. Before a pick counts, Tincazz checks them again over Discord: still entered, still in the
server, not blocked, and still meeting every rule (bypass roles honoured). A pick that fails is
dropped and another drawn, until all places are filled or nobody eligible is left. If fewer
people qualify than there are places, the giveaway ends with fewer winners ("No one eligible
entered" when there is none). A claim window starts when the winners are announced, so a slow draw or
an announcement Tincazz could not post at first never shortens it.

When many picks in a row fail, Tincazz reads the server's member list once and draws among the
entrants on it who qualify, with the same odds; each winner is still checked again. A large draw
ends up no different, only quicker.

If required roles have been deleted so that nobody can qualify (any one of them with
`role-match:all`, all of them otherwise, and no bypass role left), the giveaway ends with no
winners without checking entrants one by one. The card, the announcement and the mod log say the
role no longer exists, and `/giveaway reroll` refuses for the same reason. If Discord delays the
card or announcement and the bot posts it on a later try, it can leave the reason out; the mod log
keeps it.

### Using the loyalty bonus

`/giveaway create loyalty:True` turns on the [loyalty bonus](#loyalty-bonus) for one giveaway.
`/settings giveaways set loyalty:True` makes it the default for new giveaways here, and
`loyalty:False` on `create` then leaves it out of one. It is off until you turn it on, and changing
the default never touches a giveaway that already exists. A repeat keeps the choice of its first
run, and it can't be changed with `/giveaway edit`.

Messages from before you turned it on count too, as far back as Tincazz has paid chat coins in the
server. `/giveaway entrants` shows each entrant's bonus. A reroll or a claim redraw uses the same
bonuses as the draw: nothing sent after the end counts.

### Drops

`/giveaway drop` posts a card with a **🎁 Grab it** button and a "Spots: X of N taken" count.
Everyone who passes the rules when they press it takes a spot and wins; the press that takes the
last spot ends the drop at once, and the winners are announced right away. A drop closes after its
`duration` (24 hours by default) if not every spot is taken: then the people who grabbed a spot
are checked once more, like a draw, and those who still qualify win. A drop filled by grabbing has
no draw, so its card shows no fingerprint.

Drops have no bonus entries, loyalty bonus, claim window, scheduled start or repeat, their number of winners
can't change, entrants can't leave, and they can't be rerolled.

### Rerolling

`/giveaway reroll id` draws new winners for an ended classic giveaway:

- Without `winner`, every current winner (those who claimed included) is replaced: a full redo.
  With `winner:@member`, only that person is replaced.
- Nobody drawn before in that giveaway (a winner, a replaced winner or a claimer) can be drawn
  again.
- New picks are checked exactly like the draw. If fewer people are left than places, Tincazz
  replaces as many as it can and says so; if nobody is left, the reroll is refused.
- Each reroll is announced with a new reply that pings the new winners. A winner role moves from
  the replaced winners to the new ones; a claim window starts again for the new winners (except in
  the final round: see [Claim windows](#claim-windows)).
- A reroll is refused ("try again in a moment") while the previous round's winners have not been
  announced yet.
- Coin giveaways (the coins are already paid) and drops can't be rerolled.
- Entries are kept for 30 days after the end; after that there is nobody left to reroll.

### Claim windows

`claim-within` (10 minutes to 7 days) makes winners press **Claim** under the announcement. When
a winner's time runs out, Tincazz redraws their place automatically (same rules as a reroll) and
announces the replacement, whose own window then starts. A giveaway is redrawn at most 3 times
(staff rerolls count): the winners of the final round get no deadline, since nothing could replace
them, and keep their place. Claim windows don't apply to coin prizes (paid at the draw) or drops.

### Coin prizes

`coins` pays each winner that many coins in the draw's own transaction, so winners and payments
are recorded together or not at all. The coins are new: they come from no pot and not from the
host's wallet. Limits: 1 to 1,000,000 per winner and 5,000,000 over all winners. Every payout is
logged to the economy log ("Giveaway payout"), a filled drop included, and shows in each
winner's `/coins history` as "Giveaway prize". Giveaway coins are not gambling income: they never
count towards daily cashback. A coin giveaway can't have a claim window, can't be rerolled and
never repeats (a recurring mint would be a new coin faucet). Raising its `winners` with
`/giveaway edit` needs Manage Server, like creating it, and stays within the caps.

### Pings, the winner role and DMs

- **Ping**: the `ping` role (or the server's default giveaway ping role) is mentioned once, in the
  setup note before the card. Giveaways never ping @everyone. The role should be mentionable
  (**Allow anyone to @mention this role**). A role that isn't works only when the bot has Mention
  Everyone (its invite does not ask for it) and, for a role picked with `ping`, when the host has
  Mention Everyone in the channel too. The server's default ping role needs only the bot's
  permission; when it can't be pinged it is skipped with a note.
- **Winner role** (`winner-role`): given to each winner just before the announcement, best effort, and
  taken back from a winner replaced by a reroll or a claim redraw. It can't be @everyone, the join
  gate's role, a role with moderator permissions, or a role above the bot's highest role.
- **Winner DMs**: off by default; `/settings giveaways set dm-winners:True` turns them on. Each
  winner gets at most one DM per win, and closed DMs are never retried. Only a draw from the last
  24 hours sends DMs, so turning them on never reaches old giveaways. The announcement pings
  winners either way.

### Scheduled and repeating giveaways

`start-in` (1 minute to 30 days, such as `2h` or `1d 12h`) schedules a classic giveaway: it shows
in `/giveaway list status:scheduled` and posts when due. `repeat` (daily, weekly, or monthly as
every 30 days) queues a fresh copy each time a run ends: same settings and rules, no entries, its
own number and post, starting one interval after the previous one opened (or at once, if that
time has passed). Each run must be shorter than the interval, so at most one run per series is
live at a time; the next run is never refused, even when the server is at its limit of 25
scheduled and running giveaways. Cancelling a run, or `/giveaway edit repeat:off`, ends the
series. Coin giveaways and drops can't repeat.

## Commands

Every `id` option autocompletes the server's giveaways (`#3 · Nitro 1 month (running)`); you can
also type the number (`3` or `#3`). All replies to staff are private.

### Option formats

| Option                                            | Format                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `duration`, `ends-in`                             | One number and one unit: minutes, hours or days (`30m`, `12 hours`, `7d`), 1 minute to 30 days |
| `start-in`, `claim-within`, ages                  | Combinations of minutes, hours, days and weeks (`1d 12h`, `2w`)                                |
| `required-roles`, `bypass-roles`, `blocked-roles` | Role mentions, up to 5: `@Booster @Patron`                                                     |
| `bonus`                                           | Role mentions with a number, up to 5 roles, 1 to 10 each: `@Booster=2 @Patron=5`               |

A role can't be both blocked and required, bypass or bonus, and lists can't include @everyone.

### `/giveaway create`

| Option            | Required | Description                                                                                                        |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `prize`           | yes      | What the winners get, up to 100 characters                                                                         |
| `duration`        | yes      | How long it runs, from when the card appears                                                                       |
| `winners`         |          | 1 to 25 (default 1)                                                                                                |
| `channel`         |          | A text or announcement channel (default: this one)                                                                 |
| `description`     |          | Extra details on the card, up to 600 characters                                                                    |
| `required-roles`  |          | Roles needed to enter                                                                                              |
| `role-match`      |          | `any` (default) or `all` of the required roles                                                                     |
| `bypass-roles`    |          | Roles that skip the role, age and booster rules                                                                    |
| `blocked-roles`   |          | Roles that can never enter                                                                                         |
| `bonus`           |          | Extra entries for roles                                                                                            |
| `loyalty`         |          | Better odds for long-time, active members (default: the server's setting, off at first)                            |
| `min-account-age` |          | Minimum Discord account age, 1 hour to 365 days                                                                    |
| `min-server-time` |          | Minimum time in the server, 1 hour to 365 days                                                                     |
| `boosters-only`   |          | Only server boosters can enter                                                                                     |
| `claim-within`    |          | Winners must press Claim within this time or are redrawn (10 minutes to 7 days)                                    |
| `coins`           |          | Coins paid to each winner at the draw (needs Manage Server)                                                        |
| `ping`            |          | Role to ping when it opens (default: the server's giveaway ping role); see [Pings](#pings-the-winner-role-and-dms) |
| `winner-role`     |          | Role given to each winner (needs Manage Roles)                                                                     |
| `sponsor`         |          | Who gives the prize, shown on the card; can't enter (not a bot, not you)                                           |
| `start-in`        |          | Open it later instead of now                                                                                       |
| `repeat`          |          | `daily`, `weekly` or `monthly` (every 30 days); not with `coins`                                                   |

```text
/giveaway create prize:Nitro 1 month duration:3d winners:2
/giveaway create prize:VIP role duration:1d required-roles:@Member bonus:@Booster=2 min-server-time:7d winner-role:@VIP
/giveaway create prize:Weekly raffle duration:1d winners:3 repeat:weekly
/giveaway create prize:5,000 coins duration:1d coins:5000 winners:3
/giveaway create prize:Steam key duration:12h claim-within:24h start-in:2h ping:@Giveaways
```

### `/giveaway drop`

Takes `prize`, `winners` (how many spots, default 1), `duration` (how long it stays up if not all
grabbed, default 24 hours), and the same `channel`, `description`, role, age, booster, `coins`,
`ping`, `winner-role` and `sponsor` options as `create`. No `bonus`, `loyalty`, `claim-within`, `start-in`
or `repeat`.

```text
/giveaway drop prize:Nitro Basic winners:3
/giveaway drop prize:500 coins coins:500 winners:10 duration:2h required-roles:@Member
```

### Managing a giveaway

| Command                                                                | What it does                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/giveaway end id`                                                     | Closes a running giveaway now; the winners are drawn a moment later (a drop closes and its grabbers win).                                                                                                                                                                                                                                                                |
| `/giveaway cancel id`                                                  | Stops a scheduled or running giveaway with no winners, after you confirm: the prompt shows the prize and how many entered, since `id` also matches prize text and a cancelled giveaway can't be reopened. Only you can confirm, within 2 minutes, and the staff check runs again. The card says it was cancelled. Entries are kept for the record. Ends a repeat series. |
| `/giveaway reroll id [winner]`                                         | Draws new winners for an ended giveaway, or replaces only `winner` (see [Rerolling](#rerolling)).                                                                                                                                                                                                                                                                        |
| `/giveaway edit id [prize] [winners] [description] [ends-in] [repeat]` | Changes a scheduled or running giveaway. `ends-in` ends a running one that long from now (on a scheduled one, it sets how long it runs). `repeat` takes `off`. A drop's winners can't change; drops and coin giveaways can't repeat; raising a coin giveaway's winners needs Manage Server.                                                                              |
| `/giveaway entrants id [page]`                                         | Who entered, with their entries, 10 per page.                                                                                                                                                                                                                                                                                                                            |
| `/giveaway remove id user`                                             | Takes someone out of a running giveaway or drop, until its end time passes. They can't enter that giveaway again. To keep them out of every giveaway, use `/settings giveaways block`.                                                                                                                                                                                   |
| `/giveaway info id`                                                    | Everything about one giveaway: status and times, kind, channel, rules, prizes, ping and winner role, draws and fingerprint, winners.                                                                                                                                                                                                                                     |
| `/giveaway list [status] [page]`                                       | `running` (default, including giveaways the bot can't reach), `scheduled` or `ended` giveaways, only in channels you can view and read. Anyone can use it.                                                                                                                                                                                                               |

## Server settings

`/settings giveaways` needs Manage Server, like the rest of `/settings`.

| Command                                                                     | What it does                                                                                                                                                   |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/settings giveaways set [manager-role] [ping-role] [dm-winners] [loyalty]` | The manager role (hosts without Manage Messages), the default ping role for new giveaways, winner DMs on or off, the loyalty bonus on or off for new giveaways |
| `/settings giveaways clear setting`                                         | Clears `manager-role` or `ping-role`                                                                                                                           |
| `/settings giveaways block user\|role`                                      | Keeps a member (up to 50) or everyone holding a role (up to 25) out of every giveaway here                                                                     |
| `/settings giveaways unblock user\|role`                                    | Lifts a block                                                                                                                                                  |
| `/settings giveaways blocked`                                               | Shows the blocklist                                                                                                                                            |

A block applies at once: a blocked member can't enter, and blocking a member also removes their
entries from running giveaways and drops; blocking a role removes the entries of the members the bot
has cached as holding it, and a classic giveaway skips every other holder at the draw (a holder the
bot has not cached who entered a drop before the block can still win it, since a drop has no draw).
A blocked member who leaves stays blocked. A deleted role is removed from these settings
automatically (logged to the config log). `/settings show` and `/setup` list the giveaway settings
and flag a ping role that can't be pinged.

## Logs

| Log channel | Events                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mod log     | Giveaway created or scheduled, ended early, drawn (winners, entrants, fingerprint), rerolled (by staff) or redrawn (a claim window ran out), cancelled, edited, entrant removed |
| Economy log | Giveaway payout: the coins each winner got, for every coin giveaway, a filled drop included                                                                                     |
| Config log  | `/settings giveaways` changes, and a deleted role cleared from them                                                                                                             |

Set the channels with `/settings logs`.

## Limits

| Limit                                   | Value                                                |
| --------------------------------------- | ---------------------------------------------------- |
| Prize                                   | 100 characters                                       |
| Description                             | 600 characters                                       |
| Winners (or drop spots)                 | 1 to 25                                              |
| Duration                                | 1 minute to 30 days (drops: 24 hours by default)     |
| Start in                                | 1 minute to 30 days                                  |
| Claim window                            | 10 minutes to 7 days                                 |
| Minimum account age, time in the server | 1 hour to 365 days                                   |
| Required, bypass and blocked roles      | 5 each                                               |
| Bonus roles                             | 5, each 1 to 10 extra entries                        |
| Bonus entries per member                | 25 extra (26 entries in all)                         |
| Loyalty bonus per member                | 2 extra entries, on top of role bonuses              |
| Scheduled and running giveaways         | 25 per server (a repeat's next run is never refused) |
| Entrants per giveaway                   | 50,000                                               |
| Coin prize                              | 1 to 1,000,000 per winner, 5,000,000 in all          |
| Repeat                                  | daily, weekly, monthly (30 days)                     |
| Claim-window redraws                    | 3 (rerolls count)                                    |
| Blocklist                               | 50 members, 25 roles                                 |
| Entries kept after the end              | 30 days (winners and the giveaway are kept)          |

## Permissions the bot needs

In the giveaway's channel, Tincazz needs **View Channel**, **Send Messages** and **Read Message
History**; `/giveaway create` refuses a channel without them. It also needs **Manage Roles** (and
a role above the winner role) to give a winner role. It needs **Mention Everyone** only to ping a
role that isn't mentionable; the invite does not ask for it, so make ping roles mentionable
instead. **Add Reactions** is no longer needed for giveaways.

## Fairness and the draw fingerprint

The ended card shows a **Draw fingerprint** (12 hex digits), also in `/giveaway info` and the mod
log. It is the start of a SHA-256 hash of every entrant and their entries (`user:entries`, sorted)
as the draw saw them. Hosts can use it to show the entrant list was not changed after the draw:
the same list always gives the same fingerprint. With the loyalty bonus, the number hashed is the
entries plus the bonus, in hundredths (1 entry and a +0.85 bonus is `user:185`). After a reroll or a claim redraw it is the
fingerprint of the pool that redraw picked from (everyone not drawn before). Entries are kept 30
days after the end, then deleted; the winners and the giveaway itself stay. The draw uses a
cryptographic random number generator, and staff can't pick or exclude a winner other than through
the rules, the blocklist, `/giveaway remove` before the end and a reroll after it.

## What is intentionally missing

| Not offered                                     | Why                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Invite-count requirements, invite rewards       | Rewarding invites breaks Discord's platform manipulation policy                                  |
| Requiring members to join other servers         | The bot can't verify it, and it runs into the same policy                                        |
| Paid or coin entry fees                         | The economy has no escrow to hold and refund fees; coin prizes are minted per winner at the draw |
| Message-count, level or voice-time requirements | They would shut new members out; the [loyalty bonus](#loyalty-bonus) rewards activity instead    |
| Captchas                                        | Button entry is already bot-proof                                                                |
| Reaction entry                                  | Buttons give a private answer with the reason, bonus entries and a Leave, which reactions can't  |

## Upgrading from reaction giveaways

- Giveaways that were running when the update arrived are converted automatically, once: everyone
  who had reacted with 🎉 (bots and the host excepted) becomes an entrant with one entry, and the
  card is rewritten with the **Enter** button. Reactions added after that no longer count.
- Ended giveaways keep their card and winner as they were.
- New giveaways never use reactions, so Tincazz no longer needs **Add Reactions** for them.

## Troubleshooting

| Problem                                             | What to check                                                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The card never appears                              | The bot's View Channel, Send Messages and Read Message History in the channel. `/giveaway list` shows "Bot access blocked".                      |
| The entrant count on the card lags                  | Discord limits edits to messages older than one hour, so an older card refreshes at most every 3 minutes. The button answers are always current. |
| The role wasn't pinged                              | The role must be mentionable. Check `/settings show` for the ping role's problem.                                                                |
| A winner didn't get the winner role                 | Manage Roles, and the bot's highest role must sit above the winner role.                                                                         |
| A winner got no DM                                  | DMs are off by default (`/settings giveaways set dm-winners`), and closed DMs get nothing. The announcement still pings them.                    |
| "No one eligible entered"                           | Nobody entered, or every entrant left, was blocked or no longer met the rules at the draw. The mod log says so when a required role was deleted. |
| A reroll says nobody else can win                   | Everyone left was drawn before, left the server, no longer qualifies, or the entries were deleted 30 days after the end.                         |
| `/giveaway create` says the server has 25 giveaways | End or cancel one: scheduled and running giveaways count.                                                                                        |
| The `id` autocomplete is empty                      | You don't pass the staff check for any giveaway's channel, or none fits the subcommand (only ended ones can be rerolled, for example).           |
