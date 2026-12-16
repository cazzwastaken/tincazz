# Social commands

Fun commands for two people. They are image commands: they work in servers with Tincazz, and the
slash commands and menus also work as a user app (in DMs, group DMs and servers without the bot).
`/help social` sums them up in Discord. Where AI chat is on in a server, `@Tincazz hug ...` is a
question for AI chat; use the `?` prefix or the slash command for the GIF.

## Ship

`/ship user [other]`, `?ship @user [@user]`, or right-click a user > Apps > Ship.

- One user ships them with you; two ship them with each other. Reply to someone's message with
  `?ship` to ship yourself with them.
- The card shows both avatars, a heart filled to the love percentage (cracked when it is low, broken
  at 0%), a meter, the couple name and a verdict. The same text is in the message.
- The percentage is worked out from the two accounts, so a pair always gets the same result, in
  either order, in every server. 0% and 100% are rare (about 1 pair in 250 each); everything in
  between is equally likely.
- The couple name is the first half of the first name and the second half of the second. Letters
  that are written as one (a Thai vowel before its consonant, a joined Indic consonant) stay together.
- Shipping someone with themselves always gives 100%.
- The card draws names in Latin, Cyrillic, Greek, Chinese, Japanese, Korean, Arabic, Hebrew, Thai, Lao, Khmer,
  Myanmar, the Indic scripts (Devanagari, Bengali, Gurmukhi, Gujarati, Tamil, Telugu, Kannada,
  Malayalam, Sinhala), Armenian, Georgian and Ethiopic,
  and simple emoji. A name in another script is left off the card (it is still in the message), and emoji the card cannot draw, such as flags,
  are left out of the name.

## Actions

`/act <action> user`, `?act <action> @user`, or the action as its own command: `?hug @user`.
Reply to someone's message with `?hug` (no name) to do it to them.

| Action     | What happens                                               |
| ---------- | ---------------------------------------------------------- |
| `hug`      | you rush in and wrap your arms round them, hearts float up |
| `cuddle`   | the two of you rock and snuggle under a blanket            |
| `kiss`     | a smooch, they blush                                       |
| `slap`     | your arm winds up and swings in, leaving a red handprint   |
| `punch`    | a cartoon punch knocks them back, seeing stars             |
| `bonk`     | a squeaky mallet squashes them flat                        |
| `poke`     | three pokes, then an annoyed sweat drop                    |
| `highfive` | you both jump and your raised hands meet in the air        |
| `bite`     | chomp                                                      |
| `tickle`   | a feather, and they cannot stop giggling                   |

- The GIF loops and shows both avatars (the first frame of an animated one), with your names
  under them. A name in a script the GIF cannot draw is left off it.
- Do a kind action (hug, cuddle, kiss, poke, high five, tickle) to yourself and Tincazz does it to
  you instead; a rough one you do to yourself. Do one to Tincazz and it answers.
- Nobody is pinged: names are written in bold.
- `?pat` is `?petpet`.

### Counts

In a server with Tincazz, each action is counted from you to them, and the line under the GIF
says the total ("That's 12 hugs from A to B", "First hug from A to B!"). Self-actions count as
yours to yourself (also when Tincazz stands in). Only actions between current members of the
server count: not one done to someone who has left or was never in it, and not one done to a bot,
Tincazz included. Nothing is counted in DMs, or in a server where you use Tincazz as a user app
without the bot.

- The same action from you to the same person counts at most once a minute, so it cannot be
  farmed (the GIF still plays).
- `/act stats user [other]` (or `?act stats @user [@user]`) shows how often two people did each
  action to each other; with one user, between you and them.
- Counts belong to the server: they go when Tincazz leaves it. A member's counts, given and
  received, go 30 days after they leave: with their coins when they have a wallet there, or else
  30 days after their newest count once Discord confirms they are no longer a member. Someone
  without coins in the server who comes back after that starts from zero.
