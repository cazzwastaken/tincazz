# imaging: logic behind /bubble, /caption, /quote, /greentext, /gif, /avatar, /effect, /motivate, /meme and /petpet

The URL allowlist (`urls.ts`), the capped downloader with redirect checks, source picking
(attachment, link, reply, message link, avatar, sticker), message-link parsing, decode, bubble and
caption rendering with sharp, the Discord-style message screenshot (`message.ts`), the quote card
(`quote.ts`: greyscale avatar, fancy text, attribution), GIF encoding with a size ladder,
effects (`effects.ts`: pure frame to frame functions such as deepfry, mirrors, spin, reverse and
uncaption, with `effectNames` and `effectInfo`; the `effect`, `motivate`, `meme` and `petpet`
operations in `render.ts`; `motivate` decodes its photo at `motivateDecodeBudget` of the page
height and strip limits, since the poster around it is up to 2.5 times its pixels, and the ladder
predicts a rung's width in proportion for ops that follow the rung, `rungOutputWidth`), the job
queue (timeout, concurrency, per-user lock), prefix argument parsing, text sanitising, the `cap:*`
caption modal custom IDs, pending caption snapshots (`pending-captions.ts`: the "Caption message"
target where the bot has no cached guild or cannot see the channel, per user and message, 15
minutes, 5 per user, 500 at most, lost on restart) and the Discord adapters.

## Where to change things

Adding an image source or op: `source.ts`, `render.ts`, `frames.ts`..., keep the `urls.ts`
allowlist intact, `test/imaging-*.test.ts` and `fuzz-imaging-*.test.ts`. The allowlist and font
rules are in the root "Images".
