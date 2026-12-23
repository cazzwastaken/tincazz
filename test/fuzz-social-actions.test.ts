import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  actionNames,
  actionScenes,
  ease,
  frameTime,
  parseActArgs,
  track,
} from '../src/features/social/index.js';

const snowflake = fc.bigInt({ min: 10n ** 16n, max: 2n ** 63n - 1n }).map(String);
const action = fc.constantFrom(...actionNames);

describe('track properties', () => {
  const keys = fc
    .array(
      fc.tuple(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: -500, max: 500, noNaN: true }),
      ),
      {
        minLength: 1,
        maxLength: 8,
      },
    )
    .map((list) => [...list].sort((a, b) => a[0] - b[0]));

  it('stays between the smallest and largest key with a non-overshooting ease', async () => {
    await fc.assert(
      fc.property(
        keys,
        fc.double({ min: -1, max: 2, noNaN: true }),
        fc.constantFrom(ease.linear, ease.inOutQuad, ease.outCubic, ease.inOutSine),
        (list, t, curve) => {
          const values = list.map(([, v]) => v);
          const x = track(list.map(([at, v]) => [at, v, curve] as const))(t);
          expect(x).toBeGreaterThanOrEqual(Math.min(...values) - 1e-9);
          expect(x).toBeLessThanOrEqual(Math.max(...values) + 1e-9);
        },
      ),
    );
  });

  it('frame times are in [0, 1) for any frame index', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -1000, max: 1000 }),
        fc.integer({ min: 1, max: 60 }),
        (i, n) => {
          const t = frameTime(i, n);
          expect(t).toBeGreaterThanOrEqual(0);
          expect(t).toBeLessThan(1);
        },
      ),
    );
  });

  it('every scene gives finite poses at any time', async () => {
    await fc.assert(
      fc.property(
        action,
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        (name, t) => {
          const state = actionScenes[name].frame(t);
          for (const pose of [state.actor, state.target]) {
            for (const value of Object.values(pose)) expect(Number.isFinite(value)).toBe(true);
          }
          expect(state.front ?? '').not.toContain('NaN');
          expect(state.back ?? '').not.toContain('NaN');
        },
      ),
    );
  });
});

describe('parseActArgs properties', () => {
  const target = snowflake.chain((id) =>
    fc.constantFrom(`<@${id}>`, `<@!${id}>`, id).map((token) => ({ id, token })),
  );

  it('an alias with a target, or ?act with the action first, always parses', async () => {
    await fc.assert(
      fc.property(
        action,
        fc.option(target, { nil: undefined }),
        fc.boolean(),
        (name, user, viaAct) => {
          const rest = user ? ` ${user.token} ` : '';
          const parsed = viaAct
            ? parseActArgs('act', `${name.toUpperCase()}${rest}`)
            : parseActArgs(name, rest);
          expect(parsed).toEqual(user ? { action: name, userId: user.id } : { action: name });
        },
      ),
    );
  });

  it('never throws; anything parsed names a real action, or stats with at most two users', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 20 }), fc.string({ maxLength: 80 }), (invoked, rest) => {
        const parsed = parseActArgs(invoked, rest);
        if ('action' in parsed) expect(actionNames).toContain(parsed.action);
        if ('stats' in parsed) expect(parsed.userIds.length).toBeLessThanOrEqual(2);
      }),
    );
  });

  it('?act stats reads up to two users', async () => {
    await fc.assert(
      fc.property(fc.array(target, { maxLength: 2 }), (users) => {
        expect(parseActArgs('act', `stats ${users.map((u) => u.token).join(' ')}`)).toEqual({
          stats: true,
          userIds: users.map((u) => u.id),
        });
      }),
    );
    expect(parseActArgs('hug', 'stats')).toEqual({ error: 'usage' });
  });
});
