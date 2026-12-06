import { DiscordAPIError } from 'discord.js';
import { ModerationDispatchRefused } from './rest.js';

export type DiscordFailure = 'refused' | 'unknown';

/**
 * A local dispatch refusal or a definitive Discord rejection means the write didn't apply.
 * A request timeout (408), server error, or dropped connection leaves the outcome unknown.
 */
export function classifyDiscordError(error: unknown): DiscordFailure {
  if (error instanceof ModerationDispatchRefused) return 'refused';
  return error instanceof DiscordAPIError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
    ? 'refused'
    : 'unknown';
}
