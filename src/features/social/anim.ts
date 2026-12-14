/**
 * Keyframes and easing for the action animations. Time `t` runs over one loop, from 0 to 1; a
 * looping animation ends where it starts, so its first and last keys share a value.
 */

/** Maps progress through a segment (0 to 1) to progress through its values. */
export type Ease = (u: number) => number;

const c1 = 1.70158;

export const ease = {
  linear: (u: number) => u,
  inQuad: (u: number) => u * u,
  outQuad: (u: number) => 1 - (1 - u) * (1 - u),
  inOutQuad: (u: number) => (u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2),
  inCubic: (u: number) => u * u * u,
  outCubic: (u: number) => 1 - (1 - u) ** 3,
  inOutSine: (u: number) => -(Math.cos(Math.PI * u) - 1) / 2,
  /** overshoots a little, then settles */
  outBack: (u: number) => 1 + (c1 + 1) * (u - 1) ** 3 + c1 * (u - 1) ** 2,
  /** pulls back a little first */
  inBack: (u: number) => (c1 + 1) * u ** 3 - c1 * u ** 2,
  /** a springy settle */
  outElastic: (u: number) =>
    u <= 0 ? 0 : u >= 1 ? 1 : 2 ** (-10 * u) * Math.sin((u * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1,
  /** jumps at the end of the segment (a cut, not a move) */
  step: (u: number) => (u >= 1 ? 1 : 0),
} as const satisfies Record<string, Ease>;

/** A key: at time `at` (0-1) the value is `value`, reached from the previous key by `ease`. */
export type Key = readonly [at: number, value: number, ease?: Ease];

/**
 * A function of time through `keys` (sorted by time): the first value before the first key, the
 * last after the last one, eased in between. Throws on no keys or keys out of order.
 */
export function track(keys: readonly Key[]): (t: number) => number {
  if (keys.length === 0) throw new Error('a track needs a key');
  for (let i = 1; i < keys.length; i++) {
    if ((keys[i]?.[0] ?? 0) < (keys[i - 1]?.[0] ?? 0)) throw new Error('keys out of order');
  }
  return (t) => {
    const first = keys[0] as Key;
    if (t <= first[0]) return first[1];
    for (let i = 1; i < keys.length; i++) {
      const to = keys[i] as Key;
      if (t <= to[0]) {
        const from = keys[i - 1] as Key;
        const span = to[0] - from[0];
        const u = span > 0 ? (t - from[0]) / span : 1;
        return from[1] + (to[1] - from[1]) * (to[2] ?? ease.inOutQuad)(u);
      }
    }
    return (keys[keys.length - 1] as Key)[1];
  };
}

/** 0 outside `[start, end]`, rising to 1 and back as a smooth hump across it. */
export function bump(t: number, start: number, end: number): number {
  if (t <= start || t >= end) return 0;
  return Math.sin((Math.PI * (t - start)) / (end - start));
}

/** Progress through `[start, end]`: 0 before, 1 after, linear between. */
export function progress(t: number, start: number, end: number): number {
  if (t <= start) return 0;
  if (t >= end) return 1;
  return (t - start) / (end - start);
}

/** A sine wiggle of `cycles` whole periods per loop, so it loops seamlessly. */
export function wiggle(t: number, cycles: number, amplitude: number, phase = 0): number {
  return amplitude * Math.sin(2 * Math.PI * (cycles * t + phase));
}

/** Frame `index` of `frames` as loop time in [0, 1). */
export function frameTime(index: number, frames: number): number {
  return frames > 0 ? (((index % frames) + frames) % frames) / frames : 0;
}
