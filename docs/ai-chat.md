# AI chat

When someone @-mentions Tincazz with a question (`@Tincazz what's a pointer?`), it replies to
that message with a short LLM answer. It is stateless: there is no conversation history, and
answers are text only.

## For members

- Only a direct mention counts. `@everyone`, role mentions and a reply's ping do not.
- The question is cut at 500 characters. The system prompt asks for one to three short
  sentences, but nothing enforces it.
- **Your question is sent to a third-party AI provider (Refuseless).** Don't put anything private
  in it. Staff turning AI chat on are choosing to send their members' questions there.
- One question per 10 seconds each, and about 20 a minute across every server. A question held
  back by a limit gets no reply.
- A daily budget is shared by every server. When it runs out the bot says so once, then stays
  quiet until the next UTC day.
- If the provider fails (an error or a timeout), the bot replies that it could not answer.
- Answers come from an AI model and can be wrong. The system prompt tells it to decline illegal
  requests, sexual content involving minors, harassment and self-harm instructions, but the
  model itself does not refuse, so the prompt is the only safety layer.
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

The provider is an OpenAI-compatible API at `https://api.refuseless.com/v1`, called with plain
`fetch` (`POST /chat/completions`, 15 second timeout, at most 200 answer tokens). No reasoning
effort is sent. Prices live in `src/features/ai-chat/config.ts`.

### How the budget works

Before each call the bot reserves its worst case (the prompt's UTF-8 bytes as input tokens plus
200 output tokens) in one atomic SQLite update, and refuses when that would pass the cap. After
the call it settles to the `usage` the response reports: input, cached input and completion
tokens (reasoning tokens bill as completion). Money is stored as whole pico-USD in
`ai_chat_budget`, one row per UTC day.

- A call the provider refuses with an HTTP error is released in full.
- A timeout, or a response without `usage`, keeps the worst case reserved, since it may have been
  billed. A call can cost slightly more than reserved if the provider bills more than
  `max_tokens`, and that is billed too.
- The "out of budget" reply is claimed once per day in the same table, so it survives restarts.
  After it is posted, no more calls are reserved until the next UTC day, even if calls still in
  flight settle for less than they held.

### What is logged

Only the HTTP status or a failure kind (`timeout`, `network`, `invalid`). Never the message,
the API key or a response body.

### When every answer fails

Members then get the generic failure reply. Check `docker logs`: `the provider answered HTTP <n>`
is a refusal by the provider (a 403 can be its firewall blocking the bot's IP, a 401 a wrong key),
`the request failed (timeout|network|invalid)` is a transport problem, and `the answer was empty`
means the model spent all `max_tokens` on reasoning. An answer that stopped at the token cap is
posted with a trailing `…`.
