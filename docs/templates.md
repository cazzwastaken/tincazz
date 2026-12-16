# Avatar templates

Six image commands that put an avatar or picture into a drawn scene. Everything is drawn by the bot
(shapes, textures and the bundled fonts); no logos or template pictures are used. They work as slash
commands everywhere, including as a user app, and as `?` commands in servers with the bot.
`/help templates` sums them up in Discord.

## Picking the picture

Every template uses, in this order:

1. an attached image or GIF, or a Discord, Tenor or Giphy link (Klipy GIFs from Discord's picker work by reply),
2. the user you name (`user:` or `?wanted @someone`),
3. with a `?` command sent as a **reply**, that message's image, or its author's avatar when it has
   none,
4. otherwise your own avatar.

Animated GIFs and avatars stay animated (the frame around them stays still). Long animations are
sampled down to fewer frames, picked evenly so they play for as long, so the result stays quick to
make; `/triggered` keeps its shake fast
and plays only the first two seconds of a long animation, looping (a GIF whose first frame lasts
two seconds or more shakes like a still picture).

## Templates

The watermarks are parodies, drawn as text only: Tincazz is not affiliated with these services.

| Command                                                           | What it makes                                                                                                                                                              |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/triggered`, `?triggered [@user \| link]`                        | The picture shaking hard under a red tint, over a red TRIGGERED banner, as a fast looping GIF.                                                                             |
| `/wanted`, `?wanted [@user \| link] [name \|] [reward]`           | A torn parchment WANTED, DEAD OR ALIVE poster with the picture in sepia, the name and a reward.                                                                            |
| `/jail`, `?jail [@user \| link]`                                  | The picture in greyscale behind shaded steel bars.                                                                                                                         |
| `/rip`, `?rip [@user \| link] [name \|] [epitaph]`                | A granite headstone at night: the picture in a bronze oval, the name, the years and an epitaph.                                                                            |
| `/watermark`, `?watermark <style> [@user \| link]`, or `?<style>` | A parody watermark: `ifunny` (dark bar at the bottom), `hypercam` (Unregistered HyperCam 2), `bandicam` (top centre), `shutterstock` (diagonal grid and strip), `imgflip`. |
| `/frame`, `?frame <style> [@user \| link] [caption]`              | `painting` (a gilded museum frame with a placard), `polaroid` (pinned to a cork board, the caption handwritten) or `tv` (a wooden CRT set, the caption as a subtitle).     |

### Names, rewards and epitaphs

- **Name** (`/wanted`, `/rip`, up to 32 characters): the user's server name by default. A picture
  has no name unless you type one.
- **Reward** (`/wanted`, up to 40 characters): a number is shown in dollars (`5000`, `2.5m` and
  `1,000` all work); other text is shown as typed (`3 cookies`). With no reward, a user's bounty is
  worked out from their ID, so it is the same every time.
- **Years** (`/rip`): from the year the user's account was made to this year.
- **Epitaph** (`/rip`, up to 120 characters and 3 lines): "Gone but not forgotten" by default.
- **Caption** (`/frame`, up to 80 characters and 2 lines): the painting's title ("Untitled" by
  default), the polaroid's note or the TV's subtitle.

With a `?` command, put the name before a `|`: `?wanted my cat | $1m`, `?rip @someone Bob | gg`.
Without a `|`, all the text is the reward or the epitaph: `?wanted @someone 5 cookies`.

Mentions in the text become names, as in captions, and count as those names towards the length
limit. `||Spoilers||` are left out, so text that is all spoiler counts as empty. With a `?` command,
a 17 to 20 digit number before the text is read as a user ID, not as text.

The templates draw Latin (including accented letters), Cyrillic, Greek, Chinese, Japanese, Korean,
Arabic, Hebrew, Thai, Lao, Khmer, Myanmar, the Indic scripts, Armenian, Georgian and Ethiopic
text, numbers and emoji. Other scripts (such as Egyptian hieroglyphs) are left out: a name
written only in them falls back to the user's display name or username, and text with nothing left
is refused. Emoji are drawn in black and white, so skin tones are dropped, combined emoji show
their first part and flags show as a plain flag.

Where AI chat is on in a server, `@Tincazz wanted ...` is a question for AI chat; use the `?`
prefix or the slash command for the image.
