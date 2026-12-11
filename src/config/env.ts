import { z } from 'zod';

/** An empty value (as in a `.env` copied from `.env.example`) counts as unset. */
const emptyAsUnset = (value: unknown) => (value === '' ? undefined : value);

const envSchema = z.object({
  DISCORD_TOKEN: z
    .string({ error: 'DISCORD_TOKEN is required' })
    .min(1, 'DISCORD_TOKEN is required'),
  COMMAND_PREFIX: z.string().min(1).default('?'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  DATABASE_PATH: z.preprocess(emptyAsUnset, z.string().min(1).default('./data/tincazz.db')),
  DEV_GUILD_ID: z.preprocess(
    emptyAsUnset,
    z
      .string()
      .regex(/^\d{17,20}$/, 'DEV_GUILD_ID must be a server ID')
      .optional(),
  ),
  /** Refuseless API key. Unset means the AI chat feature is fully off. */
  REFUSELESS_API_KEY: z.preprocess(emptyAsUnset, z.string().min(1).optional()),
  /** Model id for AI chat; the default lives in `features/ai-chat/config.ts`. */
  AI_CHAT_MODEL: z.preprocess(emptyAsUnset, z.string().min(1).max(200).optional()),
  /** Daily AI chat spend cap in USD; the default lives in `features/ai-chat/config.ts`. */
  AI_CHAT_DAILY_BUDGET_USD: z.preprocess(
    emptyAsUnset,
    z.coerce
      .number({ error: 'AI_CHAT_DAILY_BUDGET_USD must be a number' })
      .positive('AI_CHAT_DAILY_BUDGET_USD must be greater than 0')
      .max(1000, 'AI_CHAT_DAILY_BUDGET_USD must be at most 1000')
      .optional(),
  ),
  /**
   * Whether AI chat shows the model the pictures attached to a question or the message it replies
   * to. Only for a model that accepts images: any other rejects the request. Unset means off.
   */
  AI_CHAT_VISION: z.preprocess(
    emptyAsUnset,
    z
      .enum(['true', 'false'], { error: 'AI_CHAT_VISION must be true or false' })
      .transform((value) => value === 'true')
      .optional(),
  ),
  /** Base URL of a SearXNG instance (JSON format enabled). Unset means AI chat answers without searching the web. */
  SEARXNG_URL: z.preprocess(emptyAsUnset, z.url({ protocol: /^https?$/ }).optional()),
});

export type Env = z.infer<typeof envSchema>;

/** Validates raw environment variables, throwing a readable error listing every problem. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
