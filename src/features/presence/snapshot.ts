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
