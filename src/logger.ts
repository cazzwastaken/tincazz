import { Logger, type LogLevel } from '@sapphire/framework';

const maxCauseDepth = 5;

/** Webhook and interaction routes carry a token in the path; it is valid for a while, so mask it. */
function redactUrl(url: string): string {
  return url
    .replace(/(\/webhooks\/\d+\/)[^/?]+/g, '$1:token')
    .replace(/(\/interactions\/\d+\/)[^/?]+/g, '$1:token');
}

/**
 * A copy of a logged value that is safe to print. A Discord REST error (`DiscordAPIError`,
 * `HTTPError`) keeps the body it sent in `requestBody`, which can hold a member's message text, a
 * quote or an AI answer, and its URL can hold an interaction token. The copy drops the body and
 * masks the token, also down a `cause` chain; the original error is never changed. Anything else
 * is returned as it is.
 */
export function redactLogValue(value: unknown, depth = 0): unknown {
  if (!(value instanceof Error) || depth > maxCauseDepth) return value;
  const cause = 'cause' in value ? redactLogValue(value.cause, depth + 1) : undefined;
  const hasBody = Object.hasOwn(value, 'requestBody');
  if (!hasBody && cause === value.cause) return value;

  const copy = Object.create(Object.getPrototypeOf(value)) as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'requestBody') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor) Object.defineProperty(copy, key, descriptor);
  }
  if (typeof copy.url === 'string') copy.url = redactUrl(copy.url);
  if ('cause' in value) copy.cause = cause;
  return copy;
}

/** The client's logger: Sapphire's own, with every value passed through `redactLogValue`. */
export class RedactingLogger extends Logger {
  public override write(level: LogLevel, ...values: readonly unknown[]): void {
    super.write(level, ...values.map((value) => redactLogValue(value)));
  }
}
