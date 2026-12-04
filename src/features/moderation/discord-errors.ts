import { DiscordAPIError } from 'discord.js';

export type DiscordFailure = 'refused' | 'unknown';

/**
 * How a failed case write ended. Only a 4xx JSON error from Discord proves the request was
 * processed and rejected; a request timeout (408), a server error (5xx), a dropped connection or
 * anything else may still have been applied.
 */
export function classifyDiscordError(error: unknown): DiscordFailure {
  return error instanceof DiscordAPIError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
    ? 'refused'
    : 'unknown';
}
