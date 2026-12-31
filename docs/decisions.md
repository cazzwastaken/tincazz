# Decisions

Things the project has decided against, and choices that look like gaps but are deliberate. Read
this before proposing one of them again. Reopening one is fine: open an issue with what has
changed.

## Decided against

| What                                                        | Instead, and why                                                                                                                                                                         |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Polls (`/poll`, `?poll`)                                    | Removed in favour of Discord's built-in polls (migration `0035_remove_polls`, see [deploy](deploy.md#polls-removed)).                                                                    |
| A starboard                                                 | The [Hall of Fame](halloffame.md) does that job: reaction-triggered, with allowed channels and an audience check.                                                                        |
| Web dashboard (review recommendation)                       | It would open a public port (the bot only makes outbound connections today), need OAuth and add a second permission model next to Discord's. `/settings` and `/setup` configure the bot. |
| More casino games before coin sinks (review recommendation) | Coins had faucets and games but little to spend them on. `/shop` now gives them somewhere to go ([games](games.md#shop)); see how much it burns before adding another way to gamble.     |
| `/privacy export` as one compressed file for everyone       | A phone cannot open a `.gz`. Only an export too large to send as it is gets compressed.                                                                                                  |
| Moderation reasons and moderators in `/privacy export`      | It would name staff members and hand out what they wrote for each other. The file gives the case and says to ask the server's staff.                                                     |
| Animated AVIF and HEIC pictures                             | The image library cannot decode them. The bot says so instead of drawing one frame or failing halfway.                                                                                   |
| Refunding bought roles when a member leaves                 | They used the role, and a refund would let people cash out before leaving. The price is burned, and the role page says so before buying.                                                 |
| Paying back a role purchase when Discord times out          | The role may have been given: that would be a free role. The bot reads the member again and only then keeps the purchase or pays back.                                                   |
| Coin transfers between members (review recommendation)      | Transfers invite farming faucets on spare accounts and trading coins outside the game.                                                                                                   |

"Review recommendation" means a suggestion from the December 2026 review of the project, not yet a
decision by the owner. The other rows are settled.

## Deliberate choices

- **No free-text quotes.** `/quote` only draws a real message's text ([quotes](quotes.md)).
- **No arbitrary hosts.** Images come from an allowlist and AI chat opens only public addresses,
  because the bot shares its host with other services (root [AGENTS.md](../AGENTS.md), "Safety").
- **No logos, brand art or template pictures**: templates are drawn and watermarks are text-only
  parodies.
- **Low-volatility gamba with a small house edge**, not big headline multipliers
  ([games](games.md)).
- **No rate limit on gamba**: `/gamba`, `?gamba` and their buttons are meant to be spammed, so they
  have no cooldown, lock or queue. Make a spin cheaper instead of limiting it.
- **Coins, settings and history are per server.** There is no global wallet.
- **Uncertain moderation writes are never retried**: staff are told instead of the bot guessing.
- **No automatic raid response**: `/raid` only acts when staff run it. A bot that guesses wrong bans
  or locks out real members; Discord's own raid alerts and AutoMod already watch for one
  ([during a raid](moderation.md#during-a-raid)).
- **`/raid ban` sends no DMs, so no Appeal buttons**: up to 200 DMs to strangers at once is what gets
  a bot flagged for spam.
- **`/raid ban` stays inside the anti-nuke limit**, small as the default is: otherwise it would be the
  quickest way for a stolen staff account to empty a server. The owner decides who is trusted.
- **A case's reason is corrected beside the case, never in it.** Overwriting it would break appeals
  and timed bans, which compare it with Discord's ban reason, and hide what staff first wrote.
  Discord can't change a ban's reason without lifting the ban, so Tincazz doesn't try.
- **The leave log never asks Discord why someone left.** One audit log request per leave would use up
  the rate limit in a raid. It waits a few seconds for the audit event instead, and a removal it
  can't recognise shows as a leave.
- **No fallback between log routes**, and routine success stays quiet.
- **Message logging and AI chat are off until a server turns them on**; reading recent channel
  messages for AI chat is a separate opt-in.
- **AI chat's server lookups are a separate opt-in and never show moderation history**, not even to
  staff: the answer is posted where everyone reads it. `/history` shows it privately. Online status
  is left out too, since it would need Discord's Presence intent.
- **AI chat has one built-in content rule**; persona, tone and topics belong to each server's own
  instructions ([AI chat](ai-chat.md)).
- **A role is on one [role panel](role-panels.md) only**, so a second panel can't get around an
  "only one" panel. What members pick there is not logged.
- **A second press on a role panel is refused, not queued**, while the first still runs. The lock
  shared with `/ban` and `/role` would make those refuse a member who is only picking a colour.
- **One SQLite file, forward-only migrations**, with snapshots instead of down migrations
  ([deploy](deploy.md#backups)).
