# Game rules

Player-facing rules for the games. The `/help` command in Discord always shows the live numbers
(it is built from the same config as the games), so trust it if this page ever disagrees.

Everyone starts with 1,000 coins. Earn more with `/daily`, `/collect`, `/bailout` and by chatting;
see `/help topic:coins`. Staff with Manage Server can change a member's balance with `/eco give` and
`/eco take` (`user`, `amount` up to 1,000,000 and a `reason`), logged to the economy log; `take` is
refused when the member has fewer coins. `?daily`, `?collect` and `?bailout` work too (with your server's prefix).
The daily card has a **Collect** button and a **Remind me** button (see
[reminders](reminders.md#daily-reminder)), which only the person who claimed can press. `/daily`
also pays back 10% of the previous UTC day's net gambling loss, at most 0.5% of what you staked that
day and 1,000 coins, so it softens a bad day without making big losing bets pay. Games are available
in every channel by default. Server admins can limit them to certain channels with `/settings games
add`; threads follow their parent channel. `/settings games remove` takes a channel off the list.
Removing or deleting the last allowed channel pauses
games across the server. To resume, allow another channel or use `/settings games reset` to allow
every channel again. The bot notifies the configured config log when a game channel is deleted,
unless that log channel was deleted too.

## Gamba

`/gamba [bet]` or `?gamba [bet]` spins three reels. A bet is `1`, `100`, `2.5k`, `all` or `half`
(1 to 10,000 coins), or 1 coin when you give none. There are no free spins. The result shows at
once, with no spinning animation. Payouts include your stake:

| Result        | Payout |
| ------------- | ------ |
| yt pair       | 2x     |
| python pair   | 4x     |
| cpp pair      | 8x     |
| yt triple     | 10x    |
| python triple | 25x    |
| cpp triple    | 100x   |

On average a spin returns about 98.7% of the bet (a ~1% house edge) before the pot. Wins sit mostly
in the common pairs, so a balance lasts: about 36% of spins pay something, and most of those double
the stake. The cpp triple's main prize is the pot and the jackpot role.

`/gamba` shows a card with **Spin again** (same bet) and, when twice the bet is at most 10,000 and
at most your balance, **Double**. Only you can use your buttons. You can press them repeatedly,
even on an older card. Each press wagers the amount shown by that card, checks your current
balance and replaces that card with the new result, so after **Double** the same card offers twice
the new bet. Triples are still announced in a reply to the card. A refused press, such as a bet you
cannot afford, is answered privately and leaves the card as it was. After very fast presses a card
may show an earlier result than your latest one until you press again; every accepted press is
still settled, and `/balance` is always current. Both `/gamba` and `?gamba` accept back-to-back
spins with no cooldown. `?gamba` replies with the reels and no buttons.

### The pot

- The pot starts at 10,000 coins and never drops below that seed.
- Bets of 100 or less add nothing to it. Bets over 100 add 3% of the whole bet, rounded down.
- A **cpp triple** wins the pot and the server's jackpot role (set by staff with `/settings jackpot set role:@Jackpot`; no role is
  given until one is set, and `/settings jackpot clear` stops giving it), plus the 100x payout.
- A **python triple** also takes 8% of the pot above the seed, on top of its 25x payout. Pairs and
  yt triples take nothing from the pot.
- Pot prizes are full-sized at bets of 500 or more and scale by `bet / 500` below that.
- One win takes at most 96x its bet from the pot for a jackpot and 2x its bet for a python triple;
  the rest stays. A 500-coin jackpot takes up to 48,000 coins, a 10,000-coin one up to 960,000.
  This keeps every spin a loss on average however big the pot gets.
- If a jackpot leaves the pot under the seed, it is topped back up.

## Coinflip

| Command                                     | What it does                                            |
| ------------------------------------------- | ------------------------------------------------------- |
| `/coinflip bot [bet] [side]`                | Flips against the bot.                                  |
| `/coinflip challenge opponent [bet] [side]` | Challenges a member, who has 60 seconds to accept.      |
| `/coinflip open [bet] [side]`               | Posts a flip that anyone can accept within 120 seconds. |

`?coinflip` (aliases `?cf`, `?flip`) does the same from a message, with the arguments in any order:
`?cf 100 t` flips against the bot, `?cf @member 50 heads` challenges, `?cf open 100` is for anyone.

- Bets run from 10 to 10,000 coins (default 10). Pick `heads` or `tails`.
- Right-clicking a member, then **Apps**, then **Coinflip challenge** sends a challenge for 10 coins
  on heads.
- Pending challenges keep their original deadline across bot restarts. If they expire while the
  bot is offline, it updates the cards when it comes back.
- Against a member the winner takes the pool minus a 3% rake (at least 1 coin) that goes into the
  gamba pot.
- Against the bot a win pays both stakes minus the same 3% of the pool, so it nets your bet minus the
  rake, and the rake goes into the pot. A loss costs the bet and adds nothing to the pot. Over many
  flips you lose 3% of what you bet, and that is exactly what the pot gains. Small rakes are
  rounded up or down at random in proportion to the fraction, so this holds at every bet.
- `/stats` counts every flip. The **Coinflip net** leaderboard counts flips against the bot only,
  because flips between members just move coins from one account to another.
- The coin spins for a few seconds before the result shows.
- You can have at most 3 open (not yet accepted or expired) challenges at once in a server, rematches
  included; cancel one or wait for it to expire to post another.
- A finished challenge has a **Rematch** button. Either player can press it: the first press
  challenges the other for the same bet and removes the button.

## Dice

`/dice [bet] [on]`, or `?dice` (alias `?roll`). Two dice are rolled against the bot and you call the
result. Bets run from 10 to 10,000 coins (default 10).

| Call             | Wins on         | Payout |
| ---------------- | --------------- | ------ |
| `high` (default) | total 8 to 12   | 2.376x |
| `low`            | total 2 to 6    | 2.376x |
| `seven`          | total 7         | 5.94x  |
| `doubles`        | both dice match | 5.94x  |
| exact 6 or 8     | that total      | 7.128x |
| exact 5 or 9     | that total      | 8.91x  |
| exact 4 or 10    | that total      | 11.88x |
| exact 3 or 11    | that total      | 17.82x |
| exact 2 or 12    | that total      | 35.64x |

Payouts are 99% of fair odds. Fractions of a coin are rounded up or down at random in proportion to
the fraction (a 10-coin high pays 23 or 24, 24 six times in ten for an average of 23.76), so the
return is 99% at every bet size. 1% of every bet goes into the gamba pot the same way (a 10-coin
roll adds a coin one time in ten). From a message: `?dice 50 seven`, `?dice =12 50`.

The roll is shown as two large dice that tumble, then the first die lands next to a `?` die, then the
result: green dice with a gold edge on a win, dimmed red on a loss. If the dice cannot be drawn the
card falls back to small dice glyphs. The result card shows the roll (`7 · HIGH ✗`), what you won or
lost (a win shows its multiplier), the odds of your call (`15/36 · 41.7% · pays 2.38x`), on a loss
the calls the roll would have won, and your balance and the pot. The shown multiplier is the
nominal payout; the coins paid are rounded as described above.

Under the result, only the player who rolled can use:

- **Roll again** rolls the same bet on the card's `Next:` call.
- **Double** rolls twice the bet (at most 10,000) on the `Next:` call. It is disabled when the
  balance cannot cover it or the bet is already at the maximum.
- **Change call** is a menu of the 14 calls with their odds. It only changes the `Next:` call on the
  card; nothing is rolled or charged until Roll again or Double is pressed.

## Shop

`/shop` (only you see it) or `?shop` (in the channel) spends your coins. Pick something to see its
price and the balance it would leave; only the **Buy** button there charges you. Coins spent in the
shop are gone: they do not go to the pot, and they do not count as gambling for cashback. If
something changed since the card was shown, nothing is charged. `/coins history` lists every
purchase. The shop works in every channel, like `/balance`.

### Streak freeze

A streak freeze costs 2,500 coins and saves your daily streak when you miss one day (days are UTC).

- You can hold one. `/stats` shows when you do.
- Your next `/daily` uses it by itself when exactly one day was missed: the streak continues, and
  the card says so. The missed day itself pays nothing.
- If you missed more than one day the streak starts over, and you keep the freeze.
- You can still buy one the day after the missed day, before you claim.

Losing a streak of 7 or more days costs 1,575 daily coins over the six days it takes to grow back
(450, 375, 300, 225, 150 and 75). It also lowers the streak bonus of your bailouts: by up to 550
coins in all if you take one a day, so 2,125 together, less than the price. A bailout opens every 30
minutes while you have fewer than 10 coins, so if you take two or more a day, saving the streak can
be worth more than the freeze costs.

A freeze still never earns more than claiming every day, which is free. Missing days on purpose
always loses: each one costs that day's claim (925 coins at 7 days) and a new freeze.

### Accents, titles and badges

These dress up your `/balance` and `/stats` cards in this server. An accent colours the bar on the
left, a badge is an emoji next to your name, and a title is a few words after it. You pick from a
fixed list; nobody can write their own.

- Most cost 2,000 to 25,000 coins. A few prestige ones cost 120,000 to 1,000,000.
- You buy each one once and keep it as long as you have a wallet here. A new one is put on at once.
- You can wear one accent, one title and one badge. Open one you own in `/shop` to wear it or take
  it off.

### Roles

When staff sell roles, `/shop` has a **Roles** page. A role is yours for good, or for the time the
page shows.

- Buying a limited role again while you have it adds the time to its current end, up to two years
  ahead.
- If Discord does not let the bot give you the role, you get your coins back. If Discord gives no
  clear answer, the bot checks again shortly and either confirms the role or pays you back.
- A role you already have can't be bought.
- If you leave the server, you lose bought roles without a refund, and they don't come back when
  you rejoin. The same goes for a role staff take away or delete.

#### For staff: selling roles

`/settings shop add role price [duration]` sells a role. The price is 500 to 10,000,000 coins. The
duration is `1h` to `365d` (like `12h`, `30d` or `2w`); leave it out to sell the role for good. Use
it again to change the price or duration: people who bought the role keep what they paid for.
`/settings shop remove` stops selling a role, and buyers keep it until their time is up. Both need
Manage Server; `add` also needs Manage Roles, and the role must be below your highest role. A server
can sell 25 roles. `/settings show section:Games and community` lists them.

The bot needs **Manage Roles** and a role above the ones it sells. It refuses, when you add a role
and again at every purchase:

- roles with moderator permissions, on the role or in a channel;
- roles of bots and integrations, and roles at or above the bot's;
- the verification role, the jackpot role, auto-roles, always-roles, prizes of running giveaways,
  ticket staff roles, the giveaway manager role and roles on a [role panel](role-panels.md). Those
  settings refuse a sold role too.

Members in an anti-nuke quarantine can't buy. Purchases, renewals and refunds go to the economy log.
When the bot can't take an expired role back, the config log says so once and the bot tries again
every hour. An expired role is taken back even if staff also gave it by hand.

## Leaderboards

`/leaderboard` (or `?top`, `?lb`, `?leaderboard`, then a board) ranks the players of one server.
A board lists only players above 0, and members who left are hidden. Ties go to the older account.

| Board                 | Counts                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------- |
| Coins                 | the current balance (the default board)                                                     |
| Biggest spin win      | the most a single gamba spin paid, pot included                                             |
| Jackpots              | gamba jackpots hit                                                                          |
| Gamba profit          | gamba winnings minus gamba bets                                                             |
| Spins                 | gamba spins played                                                                          |
| Coinflip net (vs bot) | coinflip winnings minus bets, against the bot only (flips between players only trade coins) |
| Dice net              | dice winnings minus bets                                                                    |

`/balance` and `/stats` show the same coins rank; an empty wallet has none. `?balance` and `?stats`
take a member too, and say so when they can't find the one you named.
