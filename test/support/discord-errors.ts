import { DiscordAPIError } from 'discord.js';

/** The error discord.js throws when Discord answers a REST call with `code` and HTTP `status`. */
export function apiError(
  code: number,
  status: number,
  method = 'GET',
  route = '/test',
): DiscordAPIError {
  return new DiscordAPIError({ code, message: 'Test denial' }, code, status, method, route, {});
}
