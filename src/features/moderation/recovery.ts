import { setTimeout as sleep } from 'node:timers/promises';
import { container } from '@sapphire/framework';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { moderationCases } from '../../db/schema.js';
import { logMod } from '../logs/index.js';
import { logCase, type ModerationCase } from './cases.js';

export const recoveryLimits = {
  /** Cards per server; the rest are summed up in one more card. */
  cardsPerGuild: 5,
  /** Case numbers listed in the summary card. */
  summaryIds: 20,
  /** Pause between two log posts, so a backlog can't flood Discord at startup. */
  gapMs: 500,
};

// A failed outcome save also leaves a case pending (and already posted its own card), so don't
// claim the restart was the cause.
const restartOutcome =
  '**Outcome:** Unconfirmed. Its result was never saved (cut off by a restart or a failed save). Check Discord’s audit log.';

/**
 * Moves every `pending` case to `unknown`. Only call this once, at startup, before anything can
 * create a case: a single bot instance has nothing in flight then, so a pending case was cut off
 * by the restart and its Discord result is unknown. Its interaction ID stays reserved.
 */
export function recoverPendingCases(db: DbOrTx): ModerationCase[] {
  return db
    .update(moderationCases)
    .set({ status: 'unknown' })
    .where(eq(moderationCases.status, 'pending'))
    .returning()
    .all();
}

/** Posts a card per recovered case, a few per server and one summary for the rest. Never throws. */
export async function logRecoveredCases(
  entries: readonly ModerationCase[],
  gapMs = recoveryLimits.gapMs,
): Promise<void> {
  const byGuild = new Map<string, ModerationCase[]>();
  for (const entry of entries) {
    const list = byGuild.get(entry.guildId) ?? [];
    list.push(entry);
    byGuild.set(entry.guildId, list);
  }
  let first = true;
  const pace = async () => {
    if (!first && gapMs > 0) await sleep(gapMs);
    first = false;
  };
  for (const [guildId, cases] of byGuild) {
    try {
      cases.sort((a, b) => a.id - b.id);
      for (const entry of cases.slice(0, recoveryLimits.cardsPerGuild)) {
        await pace();
        await logCase(entry, [restartOutcome]);
      }
      const rest = cases.slice(recoveryLimits.cardsPerGuild);
      if (rest.length === 0) continue;
      const listed = rest.slice(0, recoveryLimits.summaryIds).map(({ id }) => `#${id}`);
      if (rest.length > listed.length) listed.push(`and ${rest.length - listed.length} more`);
      await pace();
      await logMod(guildId, {
        type: 'moderation_notice',
        title: `${rest.length} more unconfirmed ${rest.length === 1 ? 'case' : 'cases'}`,
        lines: [
          'These cases were still pending when the bot restarted and are now marked unknown.',
          `**Cases:** ${listed.join(', ')}`,
          'Check Discord’s audit log and `/mod case` for each.',
        ],
      });
    } catch {
      container.logger.warn(`Could not log recovered moderation cases in ${guildId}`);
    }
  }
}
