import { Logger, type LogLevel } from '@sapphire/framework';

const maxDepth = 5;

/** Webhook and interaction routes carry a token in the path; it is valid for a while, so mask it. */
function redactUrl(url: string): string {
  return url
    .replace(/(\/webhooks\/\d+\/)[^/?]+/g, '$1:token')
    .replace(/(\/interactions\/\d+\/)[^/?]+/g, '$1:token');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * A copy of a logged value that is safe to print. A Discord REST error (`DiscordAPIError`,
 * `HTTPError`) keeps the body it sent in `requestBody`, which can hold a member's message text, a
 * quote or an AI answer, and its URL (or a rate limit error's) can hold an interaction or webhook
 * token. The copy drops the body and masks tokens in every string property, also inside a `cause`
 * chain, an `AggregateError`'s `errors`, arrays and plain objects; the original is never changed.
 * Anything with nothing to redact is returned as it is.
 */
export function redactLogValue(value: unknown, depth = 0): unknown {
  if (depth > maxDepth) return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => redactLogValue(item, depth + 1));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (isPlainObject(value)) {
    let changed = false;
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = redactLogValue(item, depth + 1);
      if (copy[key] !== item) changed = true;
    }
    return changed ? copy : value;
  }
  if (!(value instanceof Error)) return value;

  const replaced = new Map<PropertyKey, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'requestBody') continue;
    const item = (value as unknown as Record<PropertyKey, unknown>)[key];
    const next =
      typeof item === 'string'
        ? redactUrl(item)
        : key === 'cause' || key === 'errors'
          ? redactLogValue(item, depth + 1)
          : item;
    if (next !== item) replaced.set(key, next);
  }
  if (!Object.hasOwn(value, 'requestBody') && replaced.size === 0) return value;

  const copy = Object.create(Object.getPrototypeOf(value)) as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'requestBody') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) continue;
    Object.defineProperty(
      copy,
      key,
      replaced.has(key)
        ? {
            value: replaced.get(key),
            writable: true,
            enumerable: descriptor.enumerable ?? false,
            configurable: true,
          }
        : descriptor,
    );
  }
  return copy;
}

/** The client's logger: Sapphire's own, with every value passed through `redactLogValue`. */
export class RedactingLogger extends Logger {
  public override write(level: LogLevel, ...values: readonly unknown[]): void {
    super.write(level, ...values.map((value) => redactLogValue(value)));
  }
}
