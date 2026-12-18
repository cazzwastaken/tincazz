import { container } from '@sapphire/framework';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { guildSettings } from '../../db/schema.js';

/**
 * The per-server command prefix (`/settings prefix`). A leaf module (database and schema only), so
 * every feature that shows or parses the prefix can import it without pulling in the settings
 * cards. A server without one uses the bot's default, `COMMAND_PREFIX`.
 */

export const prefixRules = {
  maxLength: 5,
  /** Every symbol a prefix may use. Left out: `/` (slash commands), `@ # <` (mentions and
   * channels), `` ` * _ ~ | > \ `` (Discord formatting) and quotes. */
  symbols: '!$%&()+,-.:;=?[]^{}',
} as const;

const symbolSet = new Set(prefixRules.symbols);
const isAlphanumeric = (char: string) => /^[A-Za-z0-9]$/.test(char);

/** The rule as the refusal states it. */
export const prefixRuleText = `A prefix is 1 to ${prefixRules.maxLength} characters with no spaces: letters, digits and the symbols \`${[...prefixRules.symbols].join(' ')}\`, ending in a symbol (like \`!\`, \`t!\` or \`$$\`, never a word). Slash, mention, channel and formatting characters are refused so a prefix can't clash with them.`;

export type PrefixParse =
  /** `prefix` is null when the input is the default, which clears the server's own. */
  { ok: true; prefix: string | null } | { ok: false; error: string };

/**
 * Reads a prefix typed for `/settings prefix set`: trimmed, 1 to `maxLength` characters (code
 * points), only letters, digits and `prefixRules.symbols`, ending in a symbol so a word never
 * becomes a prefix (chat rewards skip every message that starts with it).
 */
export function parsePrefix(input: string, defaultPrefix: string): PrefixParse {
  const prefix = input.trim();
  const chars = [...prefix];
  if (chars.length === 0) return { ok: false, error: `Give a prefix. ${prefixRuleText}` };
  if (chars.length > prefixRules.maxLength) {
    return { ok: false, error: `That prefix is too long. ${prefixRuleText}` };
  }
  if (chars.some((char) => /\s/u.test(char))) {
    return { ok: false, error: `A prefix can't contain spaces. ${prefixRuleText}` };
  }
  if (chars.some((char) => !symbolSet.has(char) && !isAlphanumeric(char))) {
    return { ok: false, error: `That prefix has a character it can't use. ${prefixRuleText}` };
  }
  if (!symbolSet.has(chars.at(-1) as string)) {
    return { ok: false, error: `A prefix has to end in a symbol. ${prefixRuleText}` };
  }
  return { ok: true, prefix: prefix === defaultPrefix ? null : prefix };
}

/** The bot's default prefix (`COMMAND_PREFIX`) from the client options, or `?` without a client. */
export function defaultPrefix(): string {
  const configured = container.client?.options?.defaultPrefix;
  return (typeof configured === 'string' ? configured : configured?.[0]) ?? '?';
}

/** The server's own prefix, or undefined when it uses the default. */
export function storedPrefix(db: DbOrTx, guildId: string): string | undefined {
  const row = db
    .select({ prefix: guildSettings.commandPrefix })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.prefix ?? undefined;
}

/** Sets (or, with null, clears) the server's prefix and returns the previous one. */
export function setStoredPrefix(
  db: DbOrTx,
  guildId: string,
  prefix: string | null,
  now: number,
): string | undefined {
  const previous = storedPrefix(db, guildId);
  if (previous === (prefix ?? undefined)) return previous;
  db.insert(guildSettings)
    .values({ guildId, commandPrefix: prefix, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { commandPrefix: prefix, updatedAt: now },
    })
    .run();
  return previous;
}

/**
 * The prefix prefix commands use where a message was sent: the server's own, else the default (a
 * DM, a server without one, or no database yet).
 */
export function guildPrefix(
  db: DbOrTx | undefined,
  guildId: string | null | undefined,
  fallback: string = defaultPrefix(),
): string {
  if (!guildId || !db) return fallback;
  return storedPrefix(db, guildId) ?? fallback;
}

/** `guildPrefix` with the running bot's database: the one to call from commands and handlers. */
export function serverPrefix(guildId: string | null | undefined): string {
  return guildPrefix(container.db as DbOrTx | undefined, guildId);
}
