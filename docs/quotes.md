# Quotes

`/quote` turns something a member really said into an animated quote card: their avatar, their
words in a serif italic, and a signature with their name, handle and the year. It only ever quotes
a real message. There is no way to type the text yourself, so nobody can be made to "say"
something they did not.

## Quoting a message

- **Reply** to the message with `?quote`.
- `?quote <message link or ID>` or `/quote message:<link or ID>`. A bare ID is looked up in the
  channel you are in.
- Right-click (or long-press) the message, then **Apps**, then **Quote message**. This uses the
  Classic theme and quotes just that message.

The card is a looping GIF. It starts on the finished quote, so the preview shows it, then writes
the words back in. The Static theme is the exception: one still picture of the finished card.

## Themes

Pick a look with `/quote theme:` or by adding its name to the prefix command (`?quote sunset`, or
`?quote theme:sunset`). Without one you get Classic.

| Theme   | Look                                                          |
| ------- | ------------------------------------------------------------- |
| Classic | Black card, greyscale portrait and gold dust: the original    |
| Light   | Soft white card, charcoal-toned portrait and ink              |
| Paper   | Warm parchment with a sepia portrait and brown ink            |
| Sunset  | Dusk purple melting into deep coral, full-colour portrait     |
| Ocean   | Deep navy to sea teal, blue duotone portrait (on the right)   |
| Aurora  | Violet night fading into green, full-colour portrait (right)  |
| Mint    | Pale mint, green duotone portrait (on the right), pine ink    |
| Neon    | Midnight with a hot pink duotone portrait and cyan details    |
| Static  | Still card: greyscale portrait, plain text, "- Name", @handle |

Every theme keeps its text at a contrast of at least 4.5:1 against its background (the WCAG AA
level for normal text).

### Restyle buttons

A quote comes with two buttons: **Next** switches to the next theme in the list above and
**Surprise me** picks a random different one. The card is redrawn in place. Only the person who
made the quote can press them; anyone else gets a private note. A restyle reads the message again
with the same rules as a new quote, so a deleted message, or one you can no longer read, cannot be
restyled: you are told privately and the buttons are removed. If the redraw fails for another
reason (you already have an image in progress, or it took too long), the buttons stay so you can
try again. The buttons appear only where Tincazz can fetch the message
again: in a server with the bot, in a channel where it can read the history.

## Reply chains

A quote can include the conversation that led to the message: the message it replies to, the one
that one replies to, and so on, drawn as one card with each message's avatar, name and text,
oldest at the top.

- `/quote message:<link> chain:3` quotes up to 3 messages in all, the quoted one included (2 to 5).
- `?quote chain` (up to 5) or `?quote chain:3`, combined with a link or reply and a theme in any
  order: `?quote chain:4 ocean`.
- The **Quote message** menu never includes a chain.

The chain follows replies upward and stops, without failing, at the first message that:

- is not a reply, or is a forward or a reference to another channel;
- was deleted or cannot be fetched;
- was written by a bot or a webhook, or is a system notice;
- has no text, or is too long to quote on its own (see the limits below);
- would take the chain over its total limits. The oldest messages are left out, never cut.

The chain is never longer than you asked for, and at most 5 messages: Tincazz makes at most 4
message lookups for it, one per message above the quoted one.

If you asked for a chain and only the one message could be quoted, the reply says why: privately
for `/quote`, in small print under the card for `?quote`.

## Limits

- A single quote holds up to 280 characters and 8 lines.
- A chain holds up to 5 messages, 600 characters and 16 lines in all, and each message also keeps
  the single quote limits.
- Text that is too long is refused, never shortened: cutting it could change what someone said.
- Markdown is removed, mentions show as names, custom emoji as `:name:`, and spoilers are blacked
  out. Images, embeds and stickers are left out.
- Quoting has a 10 second cooldown (a refused quote does not count, so you can try again at
  once), restyles by one person are at least 3 seconds apart, and each person can have one image
  in progress at a time (a restyle counts too).

## Permissions and where it works

- Both you and Tincazz need **View Channel** and **Read Message History** in the message's channel
  to quote it by link or ID, or to include a reply chain. The bot needs **Attach Files** to answer
  `?quote`.
- Quotes stay in the server: a link to another server's message is refused.
- `/quote` and the **Quote message** menu also work as a user app, in DMs and in servers without
  the bot. There the menu quotes the message it was given, `/quote message:` cannot look messages
  up, there is no reply chain (Tincazz cannot read the conversation) and there are no restyle
  buttons.
