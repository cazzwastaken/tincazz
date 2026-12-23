import { createHash } from 'node:crypto';
import { giveaway } from './config.js';

export interface PoolEntry {
  userId: string;
  /** Entries: the chance of being drawn is proportional to it. */
  weight: number;
}

/** Returns a uniformly random integer in [0, max), such as `(max) => randomInt(max)`. */
export type PickIndex = (max: number) => number;

/**
 * A pool to draw from without replacement, as a Fenwick tree over the weights: each draw and
 * removal costs O(log n). A user appears once (the first time); entries without a positive whole
 * weight are never drawn.
 */
class WeightedPool {
  readonly ids: string[] = [];
  readonly weights: number[] = [];
  readonly tree: number[];
  total = 0;
  /** The highest power of two not above the size, where the tree search starts. */
  readonly top: number;

  constructor(pool: readonly PoolEntry[]) {
    const seen = new Set<string>();
    for (const { userId, weight } of pool) {
      if (seen.has(userId) || !Number.isSafeInteger(weight) || weight <= 0) continue;
      seen.add(userId);
      this.ids.push(userId);
      this.weights.push(weight);
      this.total += weight;
    }
    const size = this.ids.length;
    this.tree = new Array<number>(size + 1).fill(0);
    for (let i = 1; i <= size; i++) {
      this.tree[i] = (this.tree[i] as number) + (this.weights[i - 1] as number);
      const parent = i + (i & -i);
      if (parent <= size)
        this.tree[parent] = (this.tree[parent] as number) + (this.tree[i] as number);
    }
    let top = 1;
    while (top * 2 <= size) top *= 2;
    this.top = size === 0 ? 0 : top;
  }

  /** Draws one user, weighted, and removes them; undefined once the pool is empty. */
  take(pick: PickIndex): string | undefined {
    if (this.total === 0) return undefined;
    let target = pick(this.total);
    // The largest prefix whose weight is at most `target`; the user right after it is drawn.
    let index = 0;
    for (let step = this.top; step > 0; step >>= 1) {
      const next = index + step;
      if (next < this.tree.length && (this.tree[next] as number) <= target) {
        index = next;
        target -= this.tree[next] as number;
      }
    }
    const weight = this.weights[index] as number;
    this.weights[index] = 0;
    this.total -= weight;
    for (let i = index + 1; i < this.tree.length; i += i & -i) {
      this.tree[i] = (this.tree[i] as number) - weight;
    }
    return this.ids[index];
  }
}

/**
 * Draws up to `count` different users, each pick weighted by entries among those not yet drawn.
 * Deterministic for a given `pick`; fewer than `count` when the pool runs out.
 */
export function drawWeighted(pool: readonly PoolEntry[], count: number, pick: PickIndex): string[] {
  const weighted = new WeightedPool(pool);
  const winners: string[] = [];
  while (winners.length < count) {
    const userId = weighted.take(pick);
    if (userId === undefined) break;
    winners.push(userId);
  }
  return winners;
}

/** Cuts the pool down once picking people one by one has failed too often. */
export interface Narrowing {
  /** `narrow` runs once, after this many failed picks. */
  after: number;
  /**
   * The entries still worth drawing out of `rest` (those not picked yet). It may only drop entries
   * `verify` would refuse, so every eligible entrant keeps the same odds.
   */
  narrow: (rest: readonly PoolEntry[]) => Promise<readonly PoolEntry[]>;
}

/**
 * Like `drawWeighted`, but each pick must pass `verify` (still in the server, still eligible)
 * before it wins. A failed pick is dropped from the pool and another one drawn, until `count`
 * winners or the pool is empty. `verify` runs once per pick, in order; if it (or `narrowing`)
 * throws, so does this.
 */
export async function drawVerified(
  pool: readonly PoolEntry[],
  count: number,
  pick: PickIndex,
  verify: (userId: string) => Promise<boolean>,
  narrowing?: Narrowing,
): Promise<string[]> {
  let weighted = new WeightedPool(pool);
  const picked = new Set<string>();
  const winners: string[] = [];
  let failures = 0;
  while (winners.length < count) {
    const userId = weighted.take(pick);
    if (userId === undefined) break;
    picked.add(userId);
    if (await verify(userId)) winners.push(userId);
    else if (++failures === narrowing?.after) {
      const rest = pool.filter((entry) => !picked.has(entry.userId));
      weighted = new WeightedPool(await narrowing.narrow(rest));
    }
  }
  return winners;
}

/**
 * A short fingerprint of an entry pool: the first hex digits of a SHA-256 over every `id:weight`,
 * sorted, so anyone given the pool can check the draw used it.
 */
export function poolFingerprint(pool: readonly PoolEntry[]): string {
  const lines = pool.map(({ userId, weight }) => `${userId}:${weight}`).sort();
  return createHash('sha256')
    .update(lines.join('\n'))
    .digest('hex')
    .slice(0, giveaway.fingerprintLength);
}
