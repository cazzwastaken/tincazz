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
 * token. The copy drops the body and masks tokens in every string: a logged string itself, and
 * those inside an error's own properties (its `cause` chain and an `AggregateError`'s `errors`
 * included), arrays and plain objects, down to `maxDepth` levels; a reference back to an object
 * being copied reads `[Circular]`, so a cycle never leads back to the unredacted original. The
 * original is never changed. Anything with nothing to redact is returned as it is.
 */
export function redactLogValue(value: unknown): unknown {
  return redact(value, 0, new Set());
}

function redact(value: unknown, depth: number, path: Set<object>): unknown {
  if (depth > maxDepth) return value;
  if (typeof value === 'string') return redactUrl(value);
  if (!(Array.isArray(value) || isPlainObject(value) || value instanceof Error)) return value;
  if (path.has(value)) return '[Circular]';
  path.add(value);
  try {
    return redactObject(value, depth, path);
  } finally {
    path.delete(value);
  }
}

function redactObject(value: object, depth: number, path: Set<object>): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => redact(item, depth + 1, path));
    return items.some((item, index) => !Object.is(item, value[index])) ? items : value;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).map(
      ([key, item]) => [key, item, redact(item, depth + 1, path)] as const,
    );
    if (entries.every(([, item, next]) => Object.is(next, item))) return value;
    const copy: Record<string, unknown> = {};
    // Defined, not assigned: an own `__proto__` key must stay a key, not replace the prototype.
    for (const [key, , next] of entries) {
      Object.defineProperty(copy, key, {
        value: next,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return copy;
  }
  if (!(value instanceof Error)) return value;

  const replaced = new Map<PropertyKey, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'requestBody') continue;
    const item = (value as unknown as Record<PropertyKey, unknown>)[key];
    const next = redact(item, depth + 1, path);
    if (!Object.is(next, item)) replaced.set(key, next);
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
