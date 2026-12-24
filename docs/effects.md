# Image effects

`/effect` or `?effect <name> [value] [link | @user]` changes an image, GIF or avatar. Every effect
is also its own prefix command, so `?deepfry` is the same as `?effect deepfry`. Attach an image,
paste a Discord, Tenor or Giphy link, name a user to use their avatar, or reply to a message with an
image or a GIF from Discord's GIF picker (Klipy). `/effect` suggests the effects as you type (with nothing typed, a few favourites from every
family) and then the values the chosen one takes. `/help effects` lists them all in Discord.

Some effects take a value after the name: `?tint blue`, `?tile 4`, `?swirl 10`, `?rotate -90`.
Leave it out for the default. The value can also come after the link or user:
`?tint @someone blue`. A word after an effect that takes a value is read as that value, so
`?blur please` gets the valid range back instead of a blur.

The moving effects (the Motion family, `glitch`, `rainbow`, `wave` and `ripple`) turn a still image
into a short looping GIF; on a GIF they play over the whole animation (a short one is repeated so
the motion stays smooth, and a slow one, like a slideshow, moves at most once round every 6 frames).
The other warps also turn a still image into a loop (see [Warp](#warp)). A very tall image gets
fewer, longer frames over the same loop. The [GIF timing](#gif-timing) effects only work on a GIF.
Large images may be resized, and a long animation keeps only as many frames as fit (about 30 at
512 x 512, fewer for taller ones), picked evenly so it still plays for as long.

Each image command has a 10 second cooldown per person, and each person can have one image in
progress at a time. The cooldown counts images, not attempts: a command that made none (a missing
image, a mistyped effect or value, a link that is refused) can be sent again at once (once: a second miss in a row waits out the cooldown).

Several effects at once: see [Pipe](#pipe).

## Filter

| Effect     | What it does                                                      | Value                                       |
| ---------- | ----------------------------------------------------------------- | ------------------------------------------- |
| `deepfry`  | Cranks the colours and fries it to a crispy JPEG.                 |                                             |
| `jpeg`     | Crushes it through a very low quality JPEG.                       |                                             |
| `pixelate` | Big chunky pixels.                                                | blocks across, 4 to 128 (32): `?pixelate 8` |
| `blur`     | Blurs it.                                                         | strength, 1 to 10 (4): `?blur 10`           |
| `sharpen`  | Sharpens edges and details.                                       |                                             |
| `vignette` | Darkens the edges and corners, like an old lens.                  |                                             |
| `dither`   | Retro ordered dithering in a few colours.                         | levels per colour, 2 to 6 (2): `?dither 3`  |
| `glitch`   | Flickering digital glitches: torn rows and split colours (moves). |                                             |

## Mirror

| Effect  | What it does                          |
| ------- | ------------------------------------- |
| `haah`  | Mirrors the left half onto the right. |
| `waaw`  | Mirrors the right half onto the left. |
| `hooh`  | Mirrors the bottom half onto the top. |
| `woow`  | Mirrors the top half onto the bottom. |
| `hflip` | Flips it left to right.               |
| `vflip` | Flips it upside down.                 |

## Colour

| Effect      | What it does                                                           | Value                                             |
| ----------- | ---------------------------------------------------------------------- | ------------------------------------------------- |
| `invert`    | Inverts the colours.                                                   |                                                   |
| `greyscale` | Drains the colour out.                                                 |                                                   |
| `tint`      | Recolours it in shades of one colour.                                  | a colour name or hex code (red): `?tint #ff8800`  |
| `hue`       | Turns every colour around the colour wheel, keeping greys.             | degrees, -359 to 359 (180): `?hue 90`, `?hue -30` |
| `posterize` | Flattens the colours into a few bold bands.                            | levels per colour, 2 to 8 (4): `?posterize 2`     |
| `rainbow`   | Cycles it through every colour of the rainbow, greys included (moves). |                                                   |

`tint` takes red, crimson, orange, gold, yellow, lime, green, mint, teal, cyan, sky, blue, navy,
indigo, blurple, purple, violet, magenta, pink, rose, brown and sepia, or any `#rgb` or `#rrggbb`
code (`?tint sepia` is the old photo look).

## Shape

| Effect      | What it does                                                       | Value                                                  |
| ----------- | ------------------------------------------------------------------ | ------------------------------------------------------ |
| `circle`    | Crops it to a circle.                                              |                                                        |
| `uncaption` | Cuts the white caption bar off the top (refused when it has none). |                                                        |
| `rotate`    | Turns it clockwise; a minus turns it the other way.                | degrees, -359 to 359 (90): `?rotate 45`, `?rotate -90` |
| `stretch`   | Squashes it flat so it looks twice as wide.                        |                                                        |
| `squish`    | Squeezes it thin so it looks twice as tall.                        |                                                        |
| `tile`      | Repeats it in a grid.                                              | grid size, 2 to 8 (3): `?tile 5`                       |

A turn that is not a quarter turn keeps the corners in view on a transparent background, so the
image gets a little smaller. A tall image turned on its side gets as wide as the size limit allows,
rather than shrinking to its old width.

## Warp

Warps bend the picture. Each takes a strength up to 10, 5 when left out; `swirl` also takes a
minus to turn the other way.

| Effect    | What it does                                                        | Value                                             |
| --------- | ------------------------------------------------------------------- | ------------------------------------------------- |
| `swirl`   | Twists it into a whirlpool; a minus turns it the other way.         | strength, -10 to 10 (5): `?swirl 10`, `?swirl -5` |
| `bulge`   | Blows the middle up like a fisheye lens.                            | strength, 1 to 10 (5): `?bulge 8`                 |
| `implode` | Sucks the middle in like a drain.                                   | strength, 1 to 10 (5): `?implode 10`              |
| `explode` | Shatters it into shards that blow out from a flash in the middle.   | strength, 1 to 10 (5): `?explode 3`               |
| `magik`   | Melts it with seam carving, the classic magik: the detail survives. | strength, 1 to 10 (5): `?magik 10`                |
| `wave`    | Makes it wave like water (moves).                                   | strength, 1 to 10 (5): `?wave 2`                  |
| `ripple`  | Sends ripples across it like a pond, catching the light (moves).    | strength, 1 to 10 (5): `?ripple 8`                |

On a still image every warp makes a short looping GIF: `swirl`, `bulge`, `implode`, `explode` and
`magik` ease into the warp, hold it and ease back out, and `wave` and `ripple` move in a one-second
loop. On a GIF every frame is warped in full and keeps its timing, and `wave` and `ripple` move over
the whole animation like the other moving effects. `magik` carves the same seams through every
frame of a GIF, so it melts without flickering. `explode` breaks the picture into the same shards
every time. `?swirl 0` leaves the image as it is.

`magik` squeezes out the plainest parts of the picture (sky, walls, flat colour) and stretches what
is left back to full size, so faces and other detail bulge and bend. A higher strength carves more
away: about half of each side at 5, three quarters at 10.

## Motion

| Effect   | What it does                                                          |
| -------- | --------------------------------------------------------------------- |
| `spin`   | Spins it.                                                             |
| `shake`  | Shakes it.                                                            |
| `zoom`   | A dramatic zoom into the middle; a still holds the close-up a moment. |
| `bounce` | Bounces it, squashing a little as it lands.                           |
| `slide`  | Scrolls it sideways in an endless loop.                               |
| `fade`   | Fades it to black and back.                                           |

## Overlay

Found animations played over the picture, like a green screen clip in a video editor. A still
shows the picture for a few seconds, then the clip, in a loop; on a GIF the clip plays first (over
its first frame), then the GIF itself. A long GIF gives the clip about a dozen of the
frames it keeps (fewer on a tall one, never more than half).

| Effect | What it does                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boom` | The explosion reveal: a spark on black grows into a fireball that whites out the screen, and the picture appears through the fire as it burns to smoke. |

## GIF timing

These need a GIF and keep its size. `boomerang` needs at least 3 frames and `jumble` at least 4
(fewer would look the same as the original).

| Effect      | What it does                                                                  |
| ----------- | ----------------------------------------------------------------------------- |
| `reverse`   | Plays it backwards.                                                           |
| `speed`     | Plays it twice as fast.                                                       |
| `slow`      | Plays it at half speed.                                                       |
| `freeze`    | Plays it once, then stops.                                                    |
| `boomerang` | Plays it forwards, then backwards (a long GIF keeps just some of its frames). |
| `jumble`    | Shuffles its frames (the same shuffle every time).                            |

## Pipe

`/pipe` or `?pipe <effect> [value] > <effect> [value] > ... [link | @user]` (also `?chain`) chains
up to 5 effects in one image, each changing what the one before it made. The image comes from the
same places as for `/effect`: an attachment, a link, a user's avatar or a reply.

| Pipe                               | What you get                                             |
| ---------------------------------- | -------------------------------------------------------- |
| `?pipe deepfry > swirl 5`          | A deep-fried picture twisting into a whirlpool and back. |
| `?pipe spin > rainbow`             | A spinning image cycling through the rainbow.            |
| `?pipe magik > jpeg > speed`       | A melted, crushed GIF played twice as fast.              |
| `?pipe zoom > glitch > tint blue`  | A still zoomed into, glitching, all in blue.             |
| `?pipe bulge 8 > spin > boomerang` | A swelling, spinning photo that plays forwards and back. |
| `?pipe reverse > speed > speed`    | A GIF played backwards, faster still.                    |
| `?pipe deepfry > boom`             | A deep-fried picture blown up into view.                 |

- Each step is an effect with its value, written as for `/effect` (`swirl 5`, `tint #ff8800`,
  `hue -30`); leave the value out for the default. Its label works too (`Hue shift 90`).
- Steps are separated by `>`; `->`, `=>`, `→`, `＞`, `|` and `,` work too. The same effect can come
  more than once. A step takes one value: `swirl 5 5` is refused.
- A moving effect turns a still image into a GIF for the steps after it, so `?pipe spin > reverse`
  works on a photo, but `?pipe reverse > spin` does not: `reverse` comes first and needs a GIF. An
  error names its step: "Step 1 (`reverse`): That effect needs an animated GIF. Put a moving
  effect like `spin` before it, or use a GIF."
- `/pipe` completes the last effect as you type and keeps the ones before it: type
  `deepfry > sw` and pick `deepfry > swirl`, then its value (`deepfry > swirl 5`). A space after a
  finished effect and the start of the next one works too: `deepfry sw` offers `deepfry > swirl`.
  Labels and the start of a colour code complete as well (`hue s`, `tint #ff`).
- The pipe is one image: the source is read once, and every step shares the time and frame limits
  of one effect. With one or two effects, a long animation keeps as many frames as it would with a
  single effect (fewer when a step makes its frames larger); three keep about five sixths of them,
  four about three quarters and five under two thirds (25, 22 and 19 instead of 30 at 512 x 512),
  so a long pipe still finishes in time. A still set moving early keeps its frames through the
  steps after it.
