/** Hard limits for the image commands. Every guard in the pipeline reads from here. */
export const limits = {
  downloadBytes: 25 * 1024 ** 2,
  pageBytes: 2 * 1024 ** 2,
  downloadTimeoutMs: 10_000,
  maxRedirects: 3,
  maxSourceSide: 4096,
  maxSourcePages: 1000,
  /** width x page height x pages a source may decode to, before any resize */
  maxSourcePixels: 250_000_000,
  maxFrames: 100,
  maxStripPixels: 512 * 1024 * 100,
  /** tallest working frame: a tall narrow source shrinks below `minWidth` to stay under it */
  maxPageHeight: 2048,
  /** narrowest working frame; a source that would end up narrower is rejected */
  minPageWidth: 16,
  maxWidth: 512,
  minWidth: 256,
  outputBytes: 10 * 1024 ** 2,
  /**
   * most pixels (width x page height x frames) one GIF encode takes: an op keeps or makes only the
   * frames that fit (`budgetFrames` in `frames.ts`), so no op runs into the job timeout
   */
  encodePixels: 8_000_000,
  captionChars: 200,
  captionLines: 5,
  /** a message screenshot keeps this many lines and characters of text, then an ellipsis */
  messageLines: 12,
  messageChars: 600,
  /** a quote poster holds at most this many characters and lines; longer is refused, never cut */
  quoteChars: 280,
  quoteLines: 8,
  /**
   * a reply-chain quote shows at most this many messages, the quoted one included, and their text
   * together stays within these characters and lines; older messages that would go over are left
   * out (the chain is trimmed from the top, no message is ever cut)
   */
  quoteChainMessages: 5,
  quoteChainChars: 600,
  quoteChainLines: 16,
  /** the least time between two restyles by one person (each is a fetch, a render and an upload) */
  quoteRestyleCooldownMs: 3_000,
  jobTimeoutMs: 20_000,
  /**
   * most image jobs at once: startup lowers it to the usable CPUs (`configureImageWork`), since two
   * worst-case animated jobs sharing one core can reach the timeout; `IMAGE_CONCURRENCY` overrides
   */
  concurrency: 2,
  queueSize: 10,
  cooldownMs: 10_000,
} as const;
