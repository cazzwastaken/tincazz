# AI chat

When someone @-mentions Tincazz with a question (`@Tincazz how do I read the $MFT?`), it replies
to that message with an LLM answer. A reply to one of the bot's own messages counts as a
follow-up and needs no mention. It is stateless: there is no conversation history, and answers
are text only.

## For members

- A direct mention, or a reply to one of the bot's messages, is what counts. `@everyone`, role
  mentions and replies to other people do not.
- The question is cut at 500 characters.
- Answers are short and technical, in code and plain steps rather than prose. The model is
  uncensored: it covers cheating, cracking, exploits, security and other sensitive topics without
  disclaimers. Its only safety rules are no slurs or hate toward a group, nothing sexual involving
  minors, no harassment of someone in the conversation, and care around self-harm.
- **Your question is sent to a third-party AI provider (Refuseless).** Don't put anything private
  in it. When the operator enabled web search, a question that names a source or asks about
  something recent is searched first and the top results go to the model too; the query is sent to
  Brave. Staff turning AI chat on are choosing to send their members' questions there.
- One question per 10 seconds each, and about 20 a minute across every server. A question held
  back by a limit gets no reply.
- A daily budget is shared by every server. When it runs out the bot says so once, then stays
  quiet until the next UTC day.
- If the provider fails (an error or a timeout), the bot replies that it could not answer.
- Answers come from an AI model and can be wrong.
- `@Tincazz help` and the other prefix commands still run the command, not the model.

## For server staff

Off until a server turns it on, and only works if the bot's operator set an API key.
With Manage Server:

- `/settings aichat set enabled:true` turns it on in every channel (`enabled:false` turns it off).
- `/settings aichat add channel:#ask` limits it to chosen channels (up to 25); `remove` takes one
  off. With none listed it answers in every channel. A thread counts as its parent channel.
- `/settings show` (Games and community) lists the state and warns when no API key is set.

The bot needs View Channel, Send Messages (Send Messages in Threads in a thread) and Read Message
History in a channel to answer there. Without them it says nothing and spends nothing. Answers
are posted without link embeds. It stays out of the honeypot channel. A forum counts for its
posts, so listing a forum limits it to that forum's posts.

## For the operator

| Variable                   | Meaning                                                                           |
| -------------------------- | --------------------------------------------------------------------------------- |
| `REFUSELESS_API_KEY`       | Provider key. Unset or empty means the feature is fully off, in every server.     |
| `AI_CHAT_MODEL`            | Model id (default `qwen4-35b-abliterated`).                                       |
| `AI_CHAT_DAILY_BUDGET_USD` | Hard cap on spend per UTC day, shared by all servers (default `1`, up to `1000`). |
| `BRAVE_SEARCH_API_KEY`     | Optional Brave Search key. Unset means questions are answered without the web.    |

The provider is an OpenAI-compatible API at `https://api.refuseless.com/v1`, called with plain
`fetch` (`POST /chat/completions`, 25 second timeout, at most 700 answer tokens). No reasoning
effort is sent. Prices live in `src/features/ai-chat/config.ts`. The answer cap covers the model's
own reasoning tokens, which bill as completion, so a much lower cap leaves most answers empty.

The system prompt in `config.ts` is the only thing shaping the answers: an uncensored, direct
technical assistant with the short safety list above. It is worth re-reading when answers come
back evasive or padded.

### Web search

Optional: set `BRAVE_SEARCH_API_KEY` (free tier: 2,000 queries a month). Only questions that look
like they need the web are searched, so a normal question costs no query:

- a word such as _latest_, _newest_, _current_, _today_, _recent_, _news_, _release_, _version_,
  _update_, _changelog_, _download_, _price_, a year from 2023 on;
- a source: _search_, _google_, _look up_, _docs_, _documentation_, _github_, _repo_, _link_,
  _website_, _site:_.

The search runs before the budget is reserved (it costs no model tokens) and its four top results,
titles and URLs, are appended to the system message; the extra prompt tokens are reserved with the
rest. `safesearch` is off, since a game-hacking server is the audience. A failed search is logged
(`the web search failed (<reason>)`) and the answer runs without it.

### How the budget works

Before each call the bot reserves its worst case (the prompt's UTF-8 bytes, including search
results, as input tokens plus 700 output tokens) in one atomic SQLite update, and refuses when
that would pass the cap. After the call it settles to the `usage` the response reports: input,
cached input and completion tokens (reasoning tokens bill as completion). Money is stored as whole
pico-USD in `ai_chat_budget`, one row per UTC day.

- A call the provider refuses with an HTTP error is released in full.
- A timeout, or a response without `usage`, keeps the worst case reserved, since it may have been
  billed. A call can cost slightly more than reserved if the provider bills more than
  `max_tokens`, and that is billed too.
- The "out of budget" reply is claimed once per day in the same table, so it survives restarts.
  After it is posted, no more calls are reserved until the next UTC day, even if calls still in
  flight settle for less than they held.

### What is logged

Only the HTTP status or a failure kind (`timeout`, `network`, `invalid`), and for a search the
same kinds with its status. Never the message, the API key or a response body.

### When every answer fails

Members then get the generic failure reply. Check `docker logs`: `the provider answered HTTP <n>`
is a refusal by the provider (a 403 can be its firewall blocking the bot's IP, a 401 a wrong key),
`the request failed (timeout|network|invalid)` is a transport problem, and `the answer was empty`
means the model spent all `max_tokens` on reasoning. An answer that stopped at the token cap is
posted with a trailing `…`.
