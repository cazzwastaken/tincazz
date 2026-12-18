import { z } from 'zod';

/** An empty value (as in a `.env` copied from `.env.example`) counts as unset. */
const emptyAsUnset = (value: unknown) => (value === '' ? undefined : value);

const envSchema = z.object({
  DISCORD_TOKEN: z
    .string({ error: 'DISCORD_TOKEN is required' })
    .min(1, 'DISCORD_TOKEN is required'),
  COMMAND_PREFIX: z.preprocess(emptyAsUnset, z.string().trim().min(1).default('?')),
  LOG_LEVEL: z.preprocess(
    emptyAsUnset,
    z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  ),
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
  /** Base URL of a SearXNG instance (JSON format enabled). Unset means AI chat answers without searching the web. */
  SEARXNG_URL: z.preprocess(emptyAsUnset, z.url({ protocol: /^https?$/ }).optional()),
  /**
   * Image jobs to run at once. Unset means one per usable CPU (cgroup quota included), at most 2.
   */
  IMAGE_CONCURRENCY: z.preprocess(
    emptyAsUnset,
    // Plain digits only: `Number` would also read `0x2`, `1e0` or ` 2 `.
    z
      .string()
      .regex(/^\d+$/, 'IMAGE_CONCURRENCY must be a whole number')
      .transform(Number)
      .pipe(
        z
          .number()
          .min(1, 'IMAGE_CONCURRENCY must be 1 to 8')
          .max(8, 'IMAGE_CONCURRENCY must be 1 to 8'),
      )
      .optional(),
  ),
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
