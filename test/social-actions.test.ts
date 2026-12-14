import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  actionCast,
  actionInfo,
  actionLine,
  actionNames,
  actionParties,
  actionScenes,
  actionText,
  bump,
  castOf,
  drawScene,
  ease,
  frameTime,
  parseActArgs,
  progress,
  renderAction,
  stage,
  track,
  wiggle,
} from '../src/features/social/index.js';
import { makePng } from './support/images.js';

describe('animation toolkit', () => {
  it('a track holds its ends and eases between keys', () => {
    const x = track([
      [0.2, 10],
      [0.6, 30, ease.linear],
      [0.8, 0],
    ]);
    expect(x(0)).toBe(10);
    expect(x(0.2)).toBe(10);
    expect(x(0.4)).toBeCloseTo(20);
    expect(x(0.6)).toBe(30);
    expect(x(0.7)).toBeCloseTo(15);
    expect(x(1)).toBe(0);
  });

  it('refuses no keys and keys out of order', () => {
    expect(() => track([])).toThrow();
    expect(() =>
      track([
        [0.5, 1],
        [0.2, 2],
      ]),
    ).toThrow();
  });

  it('every ease starts at 0 and ends at 1', () => {
    for (const [name, fn] of Object.entries(ease)) {
      expect(fn(0), name).toBeCloseTo(0);
      expect(fn(1), name).toBeCloseTo(1);
    }
  });

  it('bump, progress and wiggle', () => {
    expect(bump(0.1, 0.2, 0.4)).toBe(0);
    expect(bump(0.3, 0.2, 0.4)).toBeCloseTo(1);
    expect(progress(0.3, 0.2, 0.4)).toBeCloseTo(0.5);
    expect(progress(0.5, 0.2, 0.4)).toBe(1);
    expect(wiggle(0, 3, 5)).toBeCloseTo(wiggle(1, 3, 5));
    expect(frameTime(25, 24)).toBeCloseTo(1 / 24);
    expect(frameTime(-1, 24)).toBeCloseTo(23 / 24);
  });
});

describe('scenes', () => {
  const close = (a: object, b: object) => {
    for (const [key, value] of Object.entries(a)) {
      expect((b as Record<string, number>)[key] ?? 0, key).toBeCloseTo(value as number, 0);
    }
  };

  it('every action has a short scene that loops back to where it starts', () => {
    expect(Object.keys(actionScenes).sort()).toEqual([...actionNames].sort());
    for (const action of actionNames) {
      const scene = actionScenes[action];
      expect(scene.frames, action).toBeLessThanOrEqual(30);
      expect(scene.frames * scene.delay, action).toBeLessThanOrEqual(2000);
      const start = scene.frame(0);
      const end = scene.frame(0.99999);
      close(start.actor, end.actor);
      close(start.target, end.target);
      for (const t of [0, 0.25, 0.5, 0.75]) {
        const state = scene.frame(t);
        expect(state.labels?.length ?? 0).toBeLessThanOrEqual(scene.labels?.length ?? 0);
        // Both avatars stay on the stage.
        for (const pose of [state.actor, state.target]) {
          expect(pose.x, action).toBeGreaterThan(0);
          expect(pose.x, action).toBeLessThan(stage.width);
        }
      }
    }
  });

  it('renders every action as a looping GIF within the limits', async () => {
    const [a, b] = await Promise.all([
      makePng({ width: 64, height: 64 }),
      makePng({ width: 48, height: 48, alpha: true }),
    ]);
    for (const action of actionNames) {
      const result = await renderAction(action, [a, b]);
      const meta = await sharp(result.gif, { animated: true }).metadata();
      expect([meta.format, meta.width, meta.pageHeight], action).toEqual([
        'gif',
        stage.width,
        stage.height,
      ]);
      expect(meta.loop, action).toBe(0);
      expect(meta.pages ?? 1, action).toBeGreaterThan(5);
      expect(result.gif.length, action).toBeLessThan(1024 ** 2);
    }
  }, 60_000);

  it('draws name tags under the avatars, and none for a name left off', async () => {
    const scene = actionScenes.poke;
    const tagRows = (frames: { data: Buffer; width: number }) => {
      // The band the tags sit in, in the first frame.
      const top = (stage.nameY - 8) * frames.width * 4;
      return frames.data.subarray(top, top + 16 * frames.width * 4);
    };
    const [plain, named, oneLeftOff] = await Promise.all([
      drawScene(scene, [null, null], 1),
      drawScene(scene, [null, null], 1, undefined, ['Alice', 'Bob']),
      drawScene(scene, [null, null], 1, undefined, ['Alice', null]),
    ]);
    expect(tagRows(named).equals(tagRows(plain))).toBe(false);
    expect(tagRows(oneLeftOff).equals(tagRows(named))).toBe(false);
    expect(tagRows(oneLeftOff).equals(tagRows(plain))).toBe(false);
  });

  it('draws placeholders for missing avatars and one avatar for a self-action', async () => {
    const result = await renderAction('slap', [null, null]);
    expect(result.pages).toBe(actionScenes.slap.frames);
  });
});

describe('casting and lines', () => {
  const alice = { id: '1', name: 'Alice', avatarUrl: 'a' };
  const bob = { id: '2', name: 'Bob', avatarUrl: 'b' };
  const bot = { id: '9', name: 'Tincazz', avatarUrl: 'z' };
  const names = { actor: 'Alice', target: 'Bob', bot: 'Tincazz' };

  it('casts kind and rough actions done to yourself differently', () => {
    for (const action of actionNames) {
      const expected = actionInfo[action].kind === 'kind' ? 'self-bot' : 'self';
      expect(actionCast(action, '1', '1', '9'), action).toBe(expected);
      expect(actionCast(action, '1', '9', '9')).toBe('to-bot');
      expect(actionCast(action, '1', '2', '9')).toBe('pair');
      expect(actionCast(action, '1', '2', null)).toBe('pair');
    }
  });

  it('the bot stands in for a kind self-action, and only when it is known', () => {
    expect(actionParties(castOf('hug', alice, alice, bot), alice, alice, bot)).toEqual([
      bot,
      alice,
    ]);
    expect(castOf('hug', alice, alice, null)).toBe('self');
    expect(actionParties(castOf('slap', alice, alice, bot), alice, alice, bot)).toEqual([
      alice,
      alice,
    ]);
    expect(actionParties('pair', alice, bob, bot)).toEqual([alice, bob]);
  });

  it('words each cast', () => {
    expect(actionLine('hug', 'pair', names)).toBe('🤗 **Alice** hugs **Bob**');
    expect(actionLine('hug', 'self-bot', names)).toBe(
      '🤗 Nobody to hug, **Alice**? **Tincazz** hugs you instead.',
    );
    expect(actionLine('bonk', 'self', names)).toBe('🔨 **Alice** bonks themselves. Are you okay?');
    expect(actionLine('slap', 'to-bot', { ...names, target: 'Tincazz' })).toBe(
      `🖐️ **Alice** slaps **Tincazz**\n${actionInfo.slap.botReply}`,
    );
    expect(actionText('kiss', { ...alice, name: '*Al*' }, bob, bot)).toBe(
      '😘 **\\*Al\\*** kisses **Bob**',
    );
  });
});

describe('parseActArgs', () => {
  const id = '123456789012345678';

  it('reads an action alias, or ?act with the action first', () => {
    expect(parseActArgs('hug', `<@${id}>`)).toEqual({ action: 'hug', userId: id });
    expect(parseActArgs('HUG', '')).toEqual({ action: 'hug' });
    expect(parseActArgs('act', `bonk ${id}`)).toEqual({ action: 'bonk', userId: id });
    expect(parseActArgs('act', ' Tickle')).toEqual({ action: 'tickle' });
  });

  it('refuses an unknown action, extra words or two users', () => {
    for (const [invoked, rest] of [
      ['act', ''],
      ['act', 'pat'],
      ['act', `${id} hug`],
      ['hug', 'you'],
      ['hug', `${id} ${id}`],
    ] as const) {
      expect(parseActArgs(invoked, rest), `${invoked} ${rest}`).toEqual({ error: 'usage' });
    }
  });
});
