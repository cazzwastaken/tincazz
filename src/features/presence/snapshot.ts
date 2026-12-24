import { count, gte } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { spins } from '../../db/schema.js';

const dayMs = 86_400_000;

/** Spins across all servers since 00:00 UTC. A total only: the status is seen by everyone. */
export function readSpinsToday(db: Db, now: number): number {
  const startOfDay = Math.floor(now / dayMs) * dayMs;
  const today = db
    .select({ total: count() })
    .from(spins)
    .where(gte(spins.createdAt, startOfDay))
    .get();
  return today?.total ?? 0;
}

/**
 * `readSpinsToday`, counted at most once per `refreshMs` and again as soon as the UTC day changes,
 * so the rotation does not scan the day's spins every time it moves on.
 */
export function spinsTodayReader(refreshMs: number): (db: Db, now: number) => number {
  let counted: { db: Db; day: number; at: number; total: number } | undefined;
  return (db, now) => {
    const day = Math.floor(now / dayMs);
    const fresh =
      counted !== undefined &&
      counted.db === db &&
      counted.day === day &&
      now >= counted.at &&
      now - counted.at < refreshMs;
    if (!fresh) counted = { db, day, at: now, total: readSpinsToday(db, now) };
    return (counted as { total: number }).total;
  };
}
