# AI chat

When someone @-mentions Tincazz with a question (`@Tincazz how do I read the $MFT?`), it replies
to that message with an LLM answer. A reply to one of the bot's own answers continues that
conversation, thread-like, without a mention. Answers are text only. It can look at pictures and
read text and code files attached to a question (see "Attachments").

## For members

- A direct mention, or a reply to one of the bot's AI answers, is what counts. `@everyone`, role
  mentions, replies to other people and replies to any other bot message (a game card, a help
  page, an error) do not. A reply that starts with the command prefix runs that command instead.
- The question is cut at 2000 characters.
- Deleting your question deletes the bot's answer to it (and the stored copy), also when it is
  deleted while the answer is still being written: the answer is deleted as soon as it is posted.
  Editing it within
  5 minutes of sending it answers again in place, like a new question (the per-user wait applies;
  if the new answer fails, the old one stays). An edit that leaves the words alone changes nothing.
- `@bot help` and `@bot help <topic>` (`@bot help coins`) are the help command. A sentence that
  starts with "help" (`@bot help me with this code`) is a question for the AI wherever AI chat is on;
  where it is off, the help card is shown as before. A `?help ...` with
  the command prefix is always the command.
- Where AI chat answers, a mention never runs an image command: `@bot pet names for a dog?` or
  `@bot reverse this list` is a question, even though `pet` and `reverse` are image commands. Use
  `?pet` or `/petpet` for the command. Where AI chat is off, the command runs as before.
- A mention with only a picture or file attached and no text asks "What is this? Explain it."
- When you reply to one of its answers it is also sent the earlier questions and answers of that
  conversation. Mentioning it again in the same channel within 10 minutes of its last answer to
  you continues that conversation too, without a reply; replying to someone else's message, or
  waiting longer, starts fresh.
- The bot has one built-in rule: it never writes sexual content involving minors. Everything else about how it answers (persona, tone, topics, what it will and will not discuss) is set by the
  server's staff with `/settings aichat prompt`, so the same question can get a different answer in
  another server. The model itself is uncensored and does not refuse on its own. The server's
  instructions are not secret: the bot may repeat them when asked.
- The model is told where it is answering: the server, the channel (or that it is a thread), who
  asked (the nickname you have in the server) and when, and it knows the bot's own slash commands
  (names and descriptions, built from the command list), so "how do I claim my daily?" gets a real
  answer. When staff turned on server lookups it can also look up more about the server (see
  "Server lookups" below). It cannot run commands or moderate from a chat answer.
- **`/explain message:<link or ID>`** asks the model about a message in the current channel (Copy
  Message Link, or its ID), in the channel, through the same limits, budget and memory as a mention (replying to its
  answer continues the conversation). It translates a message that is not in English and
  shortens a long one first. You and the bot both need View Channel and Read Message History there; refusals are shown only to you. It keeps up to 4000 characters of the message. It never reads the channel's recent messages. Regenerate on its answer asks again from a 400-character excerpt of the message, not the whole of it, and pictures are not kept.
- **Regenerate** and **Shorter** buttons sit under every answer. Only the person who asked can
  press them. Regenerate asks the same question again from the same earlier turns; Shorter asks the
  model to shorten that answer. Both edit the answer in place, count like a new question for the
  per-user wait, and keep the old answer (with a private note) if the new one fails. They stop
  working once that answer is more than 6 hours old.
- **Questions about the conversation** ("summarize the last hour", "what are they arguing about",
  "who said that", "catch me up") can read the last 25 messages of the channel, but only when staff
  turned that on with `/settings aichat context`. See "Channel context" below.
- **Questions about the server** ("who owns this server", "who joined last", "which channel is for
  help", "who has the most coins") can look up its members, roles, channels and coin stats, but only
  when staff turned that on with `/settings aichat serverinfo`. Never warnings, timeouts or bans.
  What is looked up, other members' names and IDs included, goes to the AI provider. See "Server
  lookups" below.
- When a question goes unanswered (the provider fails or times out, the reply cannot be posted,
  the daily budget runs out) the server's mod log gets a card, at most one per reason every
  minute. It carries the diagnostics and never any text: the number of calls (a rate limit, server
  error, dropped connection or an answer with no text is tried once more), questions in flight,
  the model, whether it was searched, time taken, finish reason, the provider's short error code,
  its request ID and `retry-after`, and the tokens used. The same goes to `docker compose logs bot`
  (`attempt N failed (...)`). A timeout is not retried.
- When the model returns no text twice (a reasoning model can spend the whole token cap thinking),
  the reply says it could not come up with an answer instead of a generic error; the retry asks it
  to answer directly or say it does not know. When both stopped at the token cap (all of it spent
  thinking), the reply says the question needed more room and suggests asking about a smaller part.
- **Your question is sent to a third-party AI provider (Refuseless), and the bot stores it with
  its answer for 6 hours** so a reply can continue the conversation. Don't put anything private in
  it. When the operator enabled web search, a question that names a source or asks about something
  recent is searched first and the top pages are opened and read, a link in a question is opened too, and the model can also ask for a search itself when it does not know something (the query is written by the model and may draw on the earlier turns of the conversation); the top results go to the model too; the query is sent to the bot's own search service (SearXNG), which asks public search engines.
  Staff turning AI chat on are choosing to send their members' questions there.
- One question per 10 seconds each, and about 20 questions a minute across every server (a retry
  or a web search does not count again). A question held
  back by a limit gets no reply: the bot reacts with ⏳ instead, at most once a minute per person
  (only with Add Reactions).
- A daily budget is shared by every server. When it runs out the bot says so once, then stays
  quiet until the next UTC day.
- If the provider fails (an error or a timeout), the bot replies that it could not answer.
- Answers come from an AI model and can be wrong.
- `@Tincazz help` and the other prefix commands still run the command, not the model.

## For server staff

Off until a server turns it on, and only works if the bot's operator set an API key. While it is
off, a message that starts with a mention of the bot gets a short reply saying so: members are
told to ask an admin, and anyone with Manage Server is given the command that turns it on.
Discord cannot make a reply to a message private, so it deletes itself after 15 seconds and each
person sees it at most once every 5 minutes (one at a time in a channel). A channel left off the list below stays silent.
With Manage Server:

- `/settings aichat set enabled:true` turns it on in every channel (`enabled:false` turns it off).
- `/settings aichat add channel:#ask` limits it to chosen channels (up to 25);
  `/settings aichat remove channel:#ask` takes one off. With none listed it answers in every channel. A thread counts as its parent channel.
- `/settings aichat prompt` opens a form for the server's own instructions: who the bot is here,
  how it talks, what it covers (up to 4000 characters). Submit it empty to clear. They go to the
  model after the fixed rules and are followed by a reminder that those rules still apply, so they
  can set a persona or topics but are not meant to override the one built-in rule or the formatting
  rules (the model is uncensored, so that is a request to it, not a guarantee). The log (config route) records that they changed and
  their length, never the text. `/settings show` only says whether they are set.
- `/settings aichat bypass role:@ai-guy` lets members with that role get answers in every channel,
  not only the listed ones (for `/explain`, Regenerate and Shorter too). It does not turn AI chat
  on, and the honeypot channel, limits and budget still apply. `/settings aichat bypass` with no
  role clears it; deleting the role clears it too. `@everyone` is refused.
- `/settings aichat context enabled:true` lets a question about the conversation read the last 25
  messages of the channel (off by default).
- `/settings aichat serverinfo enabled:true` lets the model look up the server's members, roles,
  channels and coin stats to answer a question (off by default). See "Server lookups" below.
- `/settings show` (Games and community) lists the state and warns when no API key is set.

The bot needs View Channel, Send Messages (Send Messages in Threads in a thread) and Read Message
History in a channel to answer there. Without them it says nothing and spends nothing. Answers
are posted without link embeds. A very long answer is attached as `answer.md` and needs Attach Files; without it the start comes as an embed. It stays out of the honeypot channel. A forum counts for its
posts, so listing a forum limits it to that forum's posts. Add Reactions is optional: it lets the
bot put ⏳ on a question held back by a limit.

## For the operator

| Variable             | Meaning                                                                       |
| -------------------- | ----------------------------------------------------------------------------- |
| `REFUSELESS_API_KEY` | Provider key. Unset or empty means the feature is fully off, in every server. |
| `SEARXNG_URL`        | Optional SearXNG base URL (`http://searxng:8080`). Unset means no web search. |

The model (`qwen4-35b-abliterated`), its prices and the daily budget (1 USD per UTC day, shared by
all servers) are constants in `src/features/ai-chat/config.ts`, not variables.

Answers are streamed: the request asks for a stream with usage in its last chunk
(`stream_options.include_usage`). The reply is posted once there are a few words to show, edited
at most every 1.2 seconds with a `▍` cursor (only the newest text, never a backlog), and replaced by the finished answer (embed, file and
buttons included). Reasoning and a `SEARCH:` request are never shown. Regenerate, Shorter and an
edited question are not streamed: their failure must leave the old answer as it is. A stream cut off before it says it is finished counts as a failed call, not as half an answer. If
the provider refuses the stream fields, or ends a stream without reporting usage (which would keep each
answer's worst case reserved all day), the bot logs `streaming turned off` and makes plain
requests until it restarts.

The provider is an OpenAI-compatible API at `https://api.refuseless.com/v1`, called with plain
`fetch` (`POST /chat/completions`, 180 second timeout, at most 8000 answer tokens). No reasoning
effort is sent. Prices live in `src/features/ai-chat/config.ts`. The answer cap covers the model's
own reasoning tokens, which bill as completion, so a much lower cap leaves most answers empty.

The built-in prompt in `config.ts` is two short parts: `basePrompt` (an AI assistant in a Discord
bot, no sexual content involving minors) and `formatPrompt` (the Discord rules the bot's own code
depends on: markdown, the `EMBED:` line, the 2000-character message, the scene block being data).
Everything about behaviour is each server's own instructions, so there is nothing here to tune when
answers come back evasive or padded: that is the server's prompt (or the model).

### Attachments

What the bot does with files attached to the question, or to the message it replies to
(`/explain` included):

- **Pictures**: always on. Up to three, from the question and the message it replies to:
  attachments (png, jpeg, webp, gif), link-preview images (through Discord's own image proxy) and
  stickers (not Lottie ones). Each is downloaded from Discord, Tenor, Giphy or Klipy only (the image
  commands' allowlist, every redirect rechecked, at most 8 MB, 10 seconds), checked to really be a
  picture, decoded with a pixel limit, scaled to at most 1568 pixels on its longest side (the first
  frame of an animation) and sent inline as a JPEG, so the provider never fetches anything itself.
  A picture that cannot be loaded is left out (an attachment is then named to the model as one it
  cannot see). Nothing is downloaded on a day that is out of budget. Each reserves a fixed 4000
  tokens of the budget. If the
  provider rejects a request that carries pictures (a model without image support does), the bot
  asks once more without them and tells the model how many it could not see; the failure is logged
  by kind only. Pictures are never stored: a follow-up sees only the text.
- **Text and code files**: a file whose name ends in a plain-text or source-code extension (`.c`,
  `.py`, `.ts`, `.json`, `.md`, `.txt`, `.log` and similar, plus Discord's `message.txt` for long
  pastes) is downloaded from Discord's CDN and its text is given to the model as data, like a
  replied-to message. Limits: at most 3 files, 100 KB each (counted on the decoded download, so a
  compressed file cannot grow past it), about 24,000 characters in all (a longer file is cut with
  `[truncated: N of M characters]`), a 10 second download timeout per file, valid UTF-8 only. A file with a
  NUL byte is binary and is refused whatever its name says. Redirects off Discord are refused.
- **Never opened**: archives (zip, gz, 7z, tar, rar, jar), Office documents (docx, xlsx, pptx are
  zips), PDF, SVG, HTML and anything not on the list. They are only named to the model as
  "attachments you cannot see", which is the defence against zip bombs and parser attacks.
- Downloads happen after the budget check, so a day that is out of budget downloads nothing. File
  text is never stored or logged; only the question is remembered, so a follow-up does not see the
  file. **Regenerate** reads the question's own files again from the original message (not the files of a
  message it replied to); if that message is gone it answers without them. The file text goes to the third-party AI provider with the question.

### What the model is told

The system message is the base and format rules, the bot's command list (sorted, so the same text
keeps the provider's prompt cache valid), then the server's own instructions, then what only this
call needs (search offers, retry hints), then a short scene block:

```
Where: the server "Foo", the channel #general (a thread).
Who: Abusive (user ID 123456789012345678).
When: Thu, 10 Dec 2026 11:52:00 GMT.
```

The time is the question's send time, not the call's, so a retry or a slow provider cannot shift
it. Names are collapsed to one line and cut at 80 characters, so a channel name cannot rewrite the
prompt. A channel or server the bot cannot see is left out of the block. With server
lookups on, the model can also ask for more about the server (see "Server lookups" below).

### Memory

An answer is remembered by its message ID (`ai_chat_turns`), together with the question, who asked
it and the answer it replied to. Replying to an answer walks that `parent_id` chain back and sends
the earlier turns as a normal user/assistant exchange, so the model sees the conversation the way a
thread reads.

- The cap is 16,000 tokens, counted as four characters each. The newest turns that fit are sent,
  and the oldest are dropped first; a single turn is always sent even if it fills the cap.
- At most 40 turns are walked, so a corrupted chain cannot loop.
- A turn older than 6 hours is ignored when it is read, and an hourly job (`ai-chat-prune`) deletes
  it, whether or not the feature is in use. A server that removes the bot loses its
  rows with everything else (`purgeGuild`), and a channel the bot cannot read never sees them sent
  anywhere else.
- A failure reply is remembered like an answer (see "Replying to another message" below). An
  answer the bot could not post is not remembered, and neither are the out-of-budget notice and
  the "AI chat is disabled" notice.
- A reply is a follow-up only when the answered message is a remembered turn of the same
  server and within its time to live. Discord reports the replied-to author whether or not the
  reply pinged, so that alone never counts. Forwards and other non-reply references are ignored.

### Replying to another message

Reply to any message and @-mention the bot with what you want done ("@bot fact check this",
"@bot explain", "@bot translate"): the replied-to message is fetched and given to the model ahead
of the question, as data (its text, the text of its embeds, its pictures and readable files, and the
names of attachments it cannot read; at most 3000 characters of text), with who wrote it. "This" and "that" in the
question mean it. For "fact check", "verify", "is this true" and similar, what the message says is
searched (only a short message without a code block, so pasted code never reaches a search engine), and links in it are opened like links in the question. The stored turn keeps a short
excerpt of the message (400 characters), so a follow-up still knows what it was about. A message
that was deleted or cannot be read is skipped and the question is answered without it. This does
not apply when you reply to one of the bot's own remembered answers: that is a follow-up and uses
the stored conversation.

Every reply the bot posts is remembered, failures and "couldn't find it" lines included, so
replying to one ("try again", "estimate it") continues the conversation instead of being ignored.

### How answers are posted

The prompt asks for Discord's own markdown (bold, italics, code blocks, bullet lists, quotes) and
no tables, which Discord shows as raw pipes. A plain answer is one message under 2000 characters.
For a comparison, a guide, a list of several items or whenever someone asks for one, the model
starts its reply with `EMBED: <title>` and the rest is posted as an embed (up to 4096 characters,
blurple, no pings). An answer longer than 2000 characters becomes an embed too instead of being
cut. Without Embed Links in the channel, an embed answer goes out as one plain message (title in
bold, cut at 2000 characters). An answer that still hits the token cap ends with `…`. An answer past 4096 characters (the model may write up to 20,000) is attached as `answer.md`, with its start in the message; without Attach Files it falls back to the embed cut at 4096, and without Embed Links to a plain message. Only the body is remembered, cut at 4096 characters. Every answer carries the Regenerate and Shorter buttons; editing the answer resets the embed, file and link-embed flag the new answer does not use.

### Channel context

With `/settings aichat context` on, a question that is about the conversation itself (a summary,
a recap, "what are they arguing about", "who said that", "this chat", "above", "catch me up")
fetches the 25 messages before it in the same channel. They are sent as data ahead of the question
(oldest first, one line each, 300 characters per message, 4000 in all, newest kept) and are not
stored. Messages of other bots, webhooks and system messages are left out; this bot's own answers
stay in. **This sends other members' messages to the third-party AI provider**, which is why it is
opt-in per server and only for questions that need it: a plain question reads no messages. The honeypot
channel is never read, the bot only reads the channel the question was asked in, and only when the asker could read that history themselves (Read Message History). Text inside the block cannot close it: triple quotes are replaced.

### Server lookups

With `/settings aichat serverinfo` on (off by default), the model can look things up in the server
the question was asked in. It decides itself when to, and only for a person's own question: a
mention, a follow-up or Regenerate, never `/explain` or Shorter.

It can read:

- the server: owner, creation date, member count, boosts, description;
- members: finding them by name, role, join date, account age, boosting, and bot or not; and one
  member's nickname, username, ID, roles, join date and account date;
- roles, with their member counts;
- channels, with their topics;
- the coin and game stats that `/stats` and `/leaderboard` show.

It cannot read warnings, timeouts, bans, notes or any other moderation history, messages, online
status or activity, or who is in voice. It cannot change anything.

A channel is listed only when the asker can view it and everyone who can read the channel the
question was asked in can view it too, because the answer is public there. The honeypot channel is
never listed.

A question gets up to 4 rounds of lookups, with up to 6 lookups in each. Every round is one more
model call, reserved and settled against the daily budget like any other.

The member list is read from Discord in pages, up to 10,000 members (in a larger server the answers
say the list is incomplete), and kept in memory for 5 minutes. It is not written to the database.

**What a lookup returned is sent to the third-party AI provider (Refuseless)**, including names,
IDs, roles and join dates of other members, which is why it is opt-in per server. The lookup results
are not stored; the answer is, for 6 hours, like any answer.

If the provider refuses tool calls, the bot logs `AI chat: server lookups turned off (refused)` and
answers without them until it restarts.

### Web search

Optional: set `SEARXNG_URL=http://searxng:8080` in `.env` to use the `searxng` service of
`docker-compose.yml` (a [SearXNG](https://docs.searxng.org) metasearch instance with no key and no
quota, published on no port, so only the bot reaches it; see [deploy](deploy.md#ai-chat)). It asks
public search engines (Google, Bing, DuckDuckGo and others) from the server's IP, so a search can
occasionally come back empty when one blocks it. Questions that look
like they need the web are searched, are searched directly:

- a word such as _latest_, _newest_, _current_, _today_, _recent_, _news_, _release_, _version_,
  _changelog_, _price_, a year from 2023 on;
- a source: _search_, _google_, _look up_, _docs_, _documentation_, _github_, _repo_, _website_,
  _site:_.

The search runs before the budget is reserved (it costs no model tokens), but never once the day's
budget is spent. Its four top results, titles and URLs, go in front of the question as a quoted
block of untrusted data (not in the system message, so a page cannot carry instructions, and a
result cannot close the block it is in); the extra prompt tokens are
reserved with the rest. `safesearch` is off, since a game-hacking server is the audience. A failed search is logged
(`the web search failed (<reason>)`) and the answer runs without it.

"Search for x", "google x" and "look up x" search `x` itself rather than the whole sentence. A bare
"look that up" lets the model write the query from the conversation. When a question did not
match those words, the model can still ask for a search itself: if it does
not know something (a recent version, an obscure tool), its whole answer is a `SEARCH: <query>`
line. The bot then searches that query and asks the model again with the results, and only that
second answer is posted. This costs one extra model call, each reserved and settled against the
daily budget like any other; it is skipped once the day's budget is spent. When the search finds
nothing, the model is asked again without the search and told so: it answers from what it knows and says what it is unsure of, and gives a concrete estimate when asked to guess. Only when it asks for a search again does the reply read "I don't know that and couldn't find it with a web
search", which is remembered like any reply. A hard limit never triggers a search.

### Opening pages

With `SEARXNG_URL` set, the bot also reads pages, so it is not limited to search snippets: the
top search results (up to three are tried, the first two that work are kept) and any links in the
question (up to two). The readable text of each (menus and scripts removed, at most 3000
characters) goes after the search results as untrusted data, in a quoted block of its own that a
page cannot close, in the same message as the question.

Opening pages is an SSRF boundary, so it lives in `src/features/ai-chat/pages.ts` and nothing else
fetches those URLs. A page is only opened when:

- the URL is http or https on the default port, with no credentials, and the host is not a private
  IP literal (in any spelling: decimal, hex, IPv6, IPv4-mapped) or a local name such as
  `localhost`, `searxng` or `*.local`;
- every address its name resolves to is public (no loopback, private, link-local, CGNAT, multicast,
  unique-local or special-purpose range), checked as the connection is made, so the socket goes to
  the address that was checked and DNS rebinding cannot swap it afterwards;
- every redirect hop passes the same checks, within one 6 second deadline and at most 3 hops.

Only HTML, plain text, markdown and JSON are read, uncompressed, at most 600 KB. HTML is parsed in a separate short-lived process with a 2 second deadline and a memory limit, one page at a time, so no page can stall or crash the bot; one that takes too long or too much memory is read as plain text with the markup removed. That process gets none of the bot's environment (token and keys), and takes up to about 300 MB of memory while it runs. Pages that need
JavaScript to show anything (little or no text) are dropped, and so are pages that block bots. The
bot identifies itself honestly in its `User-Agent` (`TincazzBot/1.0`). A page that cannot be opened
only costs a log line with the failure kind and a count (`pages not opened (network x1)`), never
the address. The sites it visits see the VPS's IP.

### How the budget works

Before each call the bot reserves its worst case (the prompt's UTF-8 bytes, including the scene,
the search results and the remembered turns, as input tokens plus 8000 output tokens) in one atomic
SQLite update, and refuses when that would pass the cap. The 8000 output tokens alone are $0.00128
(at $0.16 per million), so a first question with a few kilobytes of prompt reserves about $0.0015
to $0.002. A long conversation reserves more: with the 16,000-token memory cap full (64,000
characters, counted as one input token per byte at $0.05 per million) a call reserves about
$0.005, and attached files, pictures and opened pages add to that. The default $1 a day therefore
allows about 200 calls at the full memory cap and 500 to 700 first questions at the worst case, and
far more at what calls really cost. After the call it settles to the `usage` the response reports: input,
cached input and completion tokens (reasoning tokens bill as completion). Money is stored as whole
pico-USD in `ai_chat_budget`, one row per UTC day.

- A call the provider refuses with an HTTP error, or that never connects, is released in full, so
  an outage cannot use up the day's budget.
- A timeout, a response without `usage`, or one that breaks off after the provider began to answer
  keeps the worst case reserved, since it may have been billed (a retry reserves its own on top).
  A call can cost slightly more than reserved if the provider bills more than
  `max_tokens`, and that is billed too.
- The "out of budget" reply is claimed once per day in the same table, so it survives restarts.
  After it is posted, no more calls are reserved until the next UTC day, even if calls still in
  flight settle for less than they held.

### What is logged

Only kinds and numbers: the HTTP status or a failure kind (`timeout`, `network`, `invalid`,
`empty`), the provider's short error code and request ID, the time taken, the finish reason and the
completion tokens of an empty answer; for a search its failure kind or HTTP status, and for pages
and attachments a kind and a count. Never the message, the API key, a URL or a response body.

### When every answer fails

Members then get a failure reply. Check `docker compose logs bot`: every failed call logs one
line, `AI chat: attempt <n> failed (<what>, ...)`, where `<what>` is one of:

- `HTTP <status>`: a refusal by the provider (a 403 can be its firewall blocking the bot's IP, a
  401 a wrong key);
- `timeout`, `network` or `invalid`: a transport problem (no answer in 180 seconds, no connection,
  or an answer that broke off or could not be read);
- `empty`: the model returned no text. With `finish length` after it, it spent all `max_tokens`
  on reasoning.

The rest of the line is what was known: `code <provider code>`, `<n> ms`, `finish <reason>`,
`<n> completion tokens`, `request <id>` and `<n> in flight`. Other lines: `AI chat: the reply
failed (<error name>)` (Discord refused the reply), `AI chat: streaming turned off (refused)` or
`(no usage reported)`, `AI chat: the web search failed (<reason>)` and `AI chat: pages not opened
(<kind> x<count>)`. An answer that stopped at the token cap is posted with a trailing `…`.
