import { type DrawnResult, type DrawnStep, encodeDrawn, type GifTuning } from '../imaging/index.js';
import type { ActionName } from './actions.js';
import { bump, ease, progress, track, wiggle } from './anim.js';
import {
  arm,
  blanket,
  blush,
  burst,
  feather,
  fist,
  handprint,
  heart,
  jaws,
  lips,
  mallet,
  openHand,
  palette,
  place,
  pointingHand,
  sparkle,
  speedLines,
  star,
  sweat,
  wrapArm,
} from './sprites.js';
import { type ActionScene, drawScene, type Pose, squashed, stage } from './stage.js';

/**
 * One declarative scene per action. Time `t` runs 0 to 1 over a loop; every scene ends where it
 * starts so the GIF loops without a jump.
 */

const r = stage.avatar / 2;
const home = { actor: stage.actor, target: stage.target };

/** Blush placed on an avatar, following its pose. */
const cheeks = (pose: Pose, alpha: number) =>
  place(blush(stage.avatar, alpha), {
    x: pose.x,
    y: pose.y,
    rot: pose.rot,
    sx: pose.sx,
    sy: pose.sy,
  });

/** `count` dizzy stars circling over an avatar's head. */
function dizzy(pose: Pose, t: number, alpha: number, count = 3): string {
  if (alpha <= 0.01) return '';
  const top = pose.y - r * (pose.sy ?? 1) - 4;
  return Array.from({ length: count }, (_, k) => {
    const angle = 2 * Math.PI * (2 * t + k / count);
    return place(star(8), {
      x: pose.x + Math.cos(angle) * 38,
      y: top + Math.sin(angle) * 9,
      rot: (t * 720 + k * 40) % 360,
      alpha,
      scale: 0.8 + 0.25 * Math.sin(angle),
    });
  }).join('');
}

/** Hearts rising from around `x`, `y`, each on its own slice of the loop. */
function risingHearts(t: number, x: number, y: number, from: number, to: number, count = 3) {
  const span = (to - from) / (count + 1);
  return Array.from({ length: count }, (_, k) => {
    const p = progress(t, from + k * span, from + k * span + span * 2.2);
    if (p <= 0 || p >= 1) return '';
    return place(heart(16 + 5 * (k % 2)), {
      x: x + (k - (count - 1) / 2) * 22 + wiggle(p, 1, 5),
      y: y - 52 * p,
      scale: 0.6 + 0.5 * ease.outBack(Math.min(1, p * 3)),
      alpha: Math.sin(Math.PI * p),
    });
  }).join('');
}

const hug: ActionScene = {
  frames: 24,
  delay: 60,
  background: ['#ffb3c7', '#ff7aa2'],
  frame(t) {
    const together = track([
      [0, 0],
      [0.22, 1, ease.outBack],
      [0.78, 1],
      [1, 0, ease.inOutQuad],
    ])(t);
    const squeeze = bump(t, 0.28, 0.5) + bump(t, 0.5, 0.72);
    const actor: Pose = {
      x: home.actor.x + 54 * together,
      y: home.actor.y,
      sx: 1 - 0.07 * squeeze,
      sy: 1 + 0.05 * squeeze,
      rot: 10 * together,
    };
    const target: Pose = {
      x: home.target.x - 46 * together,
      y: home.target.y,
      sx: 1 - 0.07 * squeeze,
      sy: 1 + 0.05 * squeeze,
      rot: -10 * together,
    };
    const reach = progress(together, 0.5, 1);
    // The actor's arms run round the outside of the target, hands meeting on its far side.
    const around = r + 6;
    const wrap = 150 * reach;
    const arms =
      reach > 0
        ? `<g opacity="${Math.min(1, reach * 2).toFixed(2)}">${wrapArm(target, around, 232, 232 + wrap)}${wrapArm(
            target,
            around,
            128,
            128 - wrap * 0.85,
          )}</g>`
        : '';
    return {
      actor,
      target,
      front:
        arms +
        cheeks(target, together) +
        risingHearts(t, (actor.x + target.x) / 2, 62, 0.22, 0.95, 4),
    };
  },
};

const cuddle: ActionScene = {
  frames: 28,
  delay: 70,
  background: ['#c7b3ff', '#ff9ec4'],
  frame(t) {
    const sway = wiggle(t, 1, 1);
    const bob = wiggle(t, 2, 2.5);
    const actor: Pose = { x: 146 + 6 * sway, y: 116 + bob, rot: 14 + 6 * sway };
    const target: Pose = { x: 220 + 6 * sway, y: 116 - bob, rot: -14 + 6 * sway };
    const twinkle = [0, 1, 2, 3]
      .map((k) => {
        const p = (t + k / 4) % 1;
        return place(sparkle(7), {
          x: [72, 300, 110, 270][k] ?? 0,
          y: [52, 60, 34, 30][k] ?? 0,
          scale: Math.sin(Math.PI * p),
          rot: 45 * p,
        });
      })
      .join('');
    const floating = [0, 1, 2]
      .map((k) => {
        const p = (t + k / 3) % 1;
        return place(heart(15), {
          x: 183 + wiggle(p, 1, 10, k / 3),
          y: 60 - 40 * p,
          alpha: Math.sin(Math.PI * p),
          scale: 0.8 + 0.3 * p,
        });
      })
      .join('');
    return {
      actor,
      target,
      targetOnTop: true,
      front:
        cheeks(actor, 0.9) +
        cheeks(target, 0.9) +
        place(blanket(260, 4 * sway), { x: 183, y: 162 }) +
        floating +
        twinkle,
    };
  },
};

const kiss: ActionScene = {
  frames: 24,
  delay: 60,
  background: ['#ffc2d6', '#ff6f9a'],
  labels: [{ text: 'smooch!', size: 34, fill: '#ffffff', outline: '#d81b60' }],
  frame(t) {
    const lean = track([
      [0, 0],
      [0.3, 1, ease.outBack],
      [0.62, 1],
      [0.86, 0, ease.inOutQuad],
    ])(t);
    const smooch = bump(t, 0.3, 0.62);
    const actor: Pose = {
      x: home.actor.x + 60 * lean,
      y: home.actor.y - 6 * lean,
      rot: 14 * lean,
    };
    const pop = bump(t, 0.32, 0.5);
    const target: Pose = {
      x: home.target.x + 4 * smooch,
      y: home.target.y,
      sx: 1 + 0.05 * pop,
      sy: 1 + 0.08 * pop,
      rot: -8 * smooch,
    };
    const flushed = track([
      [0.32, 0],
      [0.42, 1],
      [0.86, 1],
      [0.98, 0],
    ])(t);
    const contact = { x: target.x - r * 0.62, y: target.y - 8 };
    const mark = track([
      [0.4, 0],
      [0.44, 1],
      [0.8, 1],
      [0.95, 0],
    ])(t);
    const burstHearts = [0, 1, 2, 3, 4]
      .map((k) => {
        const p = progress(t, 0.36 + k * 0.03, 0.86 + k * 0.02);
        if (p <= 0 || p >= 1) return '';
        const angle = -Math.PI / 2 + (k - 2) * 0.5;
        return place(heart(14 + 3 * (k % 3), k % 2 ? palette.heart : '#ff9ec0'), {
          x: contact.x + Math.cos(angle) * 70 * ease.outCubic(p),
          y: contact.y - 20 + Math.sin(angle) * 60 * ease.outCubic(p),
          alpha: 1 - p * p,
          scale: 0.5 + 0.7 * ease.outBack(Math.min(1, p * 2)),
        });
      })
      .join('');
    const lipsPop = bump(t, 0.3, 0.56);
    return {
      actor,
      target,
      front:
        cheeks(target, flushed) +
        place(lips(), {
          x: target.x - r * 0.42,
          y: target.y + 16,
          scale: 0.45,
          alpha: mark * 0.9,
          rot: -15,
        }) +
        place(lips(), { x: contact.x, y: contact.y, scale: 1.3 * lipsPop }) +
        burstHearts,
      labels: [
        {
          x: 236,
          y: 36,
          scale: track([
            [0.34, 0],
            [0.44, 1, ease.outBack],
            [0.74, 1],
            [0.82, 0, ease.inQuad],
          ])(t),
        },
      ],
    };
  },
};

const slap: ActionScene = {
  frames: 20,
  delay: 50,
  background: ['#9ad0ff', '#4f8df5'],
  labels: [{ text: 'SLAP!', size: 46, fill: '#ff3b3b', outline: '#3a0d0d' }],
  frame(t) {
    const hit = 0.4;
    const lunge = bump(t, 0.2, 0.62);
    const actor: Pose = {
      x: home.actor.x + 16 * lunge,
      y: home.actor.y,
      rot: 10 * lunge,
    };
    const recoil = track([
      [hit, 0],
      [hit + 0.05, 1, ease.outQuad],
      [0.62, 0.85],
      [0.92, 0, ease.outBack],
    ])(t);
    const target: Pose = {
      x: home.target.x + 34 * recoil,
      y: home.target.y - 4 * recoil,
      sx: 1 - 0.1 * bump(t, hit, hit + 0.14),
      rot: 30 * recoil,
    };
    const handX = track([
      [0, 120],
      [0.24, 104, ease.outQuad],
      [hit, 226, ease.inQuad],
      [hit + 0.12, 262, ease.outQuad],
    ])(t);
    const handAlpha = track([
      [0.04, 0],
      [0.12, 1],
      [hit + 0.08, 1],
      [hit + 0.16, 0],
    ])(t);
    const handRot = track([
      [0, -10],
      [0.24, -40, ease.outQuad],
      [hit, 95, ease.inQuad],
      [hit + 0.12, 110],
    ])(t);
    const swipe = bump(t, 0.28, hit + 0.04);
    // The hand is raised above the actor, then comes down across to the target's cheek.
    const handY = track([
      [0, 96],
      [0.24, 62, ease.outQuad],
      [hit, 106, ease.inQuad],
    ])(t);
    const impact = bump(t, hit - 0.01, hit + 0.22);
    const print = track([
      [hit, 0],
      [hit + 0.02, 1, ease.step],
      [0.8, 1],
      [0.97, 0],
    ])(t);
    return {
      actor,
      target,
      back: place(burst(48, '#ffffff'), { x: 206, y: 106, scale: impact, rot: 12 }),
      front:
        place(handprint(), {
          x: target.x - 14,
          y: target.y + 6,
          rot: (target.rot ?? 0) - 10,
          alpha: print,
        }) +
        place(speedLines(70, swipe), { x: handX - 20, y: handY, alpha: swipe }) +
        place(openHand(), { x: handX, y: handY, rot: handRot, alpha: handAlpha, scale: 1.15 }),
      labels: [{ x: 262, y: 34, scale: 1.1 * impact }],
    };
  },
};

const punch: ActionScene = {
  frames: 20,
  delay: 50,
  background: ['#ffcf8a', '#ff7a45'],
  labels: [{ text: 'POW!', size: 48, fill: '#ffe14d', outline: '#5a1d00' }],
  frame(t) {
    const hit = 0.36;
    const actor: Pose = {
      x: track([
        [0, 100],
        [0.22, 86, ease.outQuad],
        [hit, 140, ease.inQuad],
        [0.6, 140],
        [0.86, 100, ease.inOutQuad],
      ])(t),
      y: home.actor.y,
      rot: track([
        [0, 0],
        [0.22, -8],
        [hit, 12, ease.inQuad],
        [0.6, 12],
        [0.86, 0],
      ])(t),
    };
    const reach = track([
      [0, -20],
      [0.22, -20],
      [hit, 2, ease.inQuad],
      [0.56, 2],
      [0.78, -20],
    ])(t);
    const knocked = track([
      [hit, 0],
      [hit + 0.06, 1, ease.outQuad],
      [0.64, 1],
      [0.92, 0, ease.inOutQuad],
    ])(t);
    const target: Pose = {
      x: home.target.x + 40 * knocked,
      y: home.target.y,
      sx: 1 - 0.14 * bump(t, hit, hit + 0.14),
      rot: 20 * knocked,
    };
    const impact = bump(t, hit - 0.01, hit + 0.24);
    const fistAlpha = track([
      [0.25, 0],
      [0.3, 1],
      [0.66, 1],
      [0.76, 0],
    ])(t);
    return {
      actor,
      target,
      back: place(burst(54, '#fff3b0'), { x: 222, y: 112, scale: impact, rot: -8 }),
      front:
        place(speedLines(60, bump(t, 0.24, hit + 0.04)), {
          x: actor.x + 20 + reach,
          y: 118,
        }) +
        place(fist(), { x: actor.x + r + 22 + reach, y: 120, alpha: fistAlpha, scale: 1.1 }) +
        dizzy(target, t, bump(t, 0.44, 0.96)),
      labels: [{ x: 250, y: 36, scale: 1.1 * impact }],
    };
  },
};

const bonk: ActionScene = {
  frames: 22,
  delay: 55,
  background: ['#d6c2ff', '#8a6cf0'],
  labels: [{ text: 'BONK!', size: 46, fill: '#ffe14d', outline: '#2d1560' }],
  frame(t) {
    const hit = 0.42;
    // At rest the mallet is held forward so its head stays in frame; only the quick windup
    // swings it over the top edge.
    const angle = track([
      [0, -20],
      [0.3, -72, ease.outQuad],
      [hit, 10, ease.inCubic],
      [hit + 0.06, 2, ease.outQuad],
      [0.66, 2],
      [0.9, -20, ease.inOutQuad],
    ])(t);
    const hop = bump(t, 0.24, 0.6);
    const actor: Pose = {
      x: home.actor.x + 12 * hop,
      y: home.actor.y - 10 * hop,
      rot: 6 * hop,
    };
    const squish = track([
      [hit, 1],
      [hit + 0.04, 0.62, ease.outQuad],
      [0.64, 0.66],
      [0.86, 1, ease.outElastic],
    ])(t);
    const target = squashed(home.target, squish);
    const pivot = { x: 150, y: 62 + 6 * hop };
    const hand = { x: pivot.x, y: pivot.y + 6 };
    const impact = bump(t, hit - 0.01, hit + 0.22);
    return {
      actor,
      target,
      back: place(burst(40, '#ffffff'), { x: 262, y: 64, scale: impact }),
      front:
        arm({ x: actor.x + r * 0.62, y: actor.y - 10 }, { x: actor.x + 44, y: 76 }, hand) +
        place(mallet(), { x: pivot.x, y: pivot.y, rot: angle, scale: 0.82 }) +
        dizzy(target, t, bump(t, 0.5, 0.96)),
      labels: [{ x: 300, y: 112, scale: 1.05 * impact }],
    };
  },
};

const poke: ActionScene = {
  frames: 24,
  delay: 50,
  background: ['#b8f0d8', '#4cc9a0'],
  labels: [{ text: 'poke!', size: 30, fill: '#ffffff', outline: '#1d5c48' }],
  frame(t) {
    const starts = [0.1, 0.28, 0.46];
    const heights = [116, 104, 128];
    let press = 0;
    let which = -1;
    for (const [i, start] of starts.entries()) {
      const p = bump(t, start, start + 0.14);
      if (p > press) {
        press = p;
        which = i;
      }
    }
    const last = which < 0 ? 2 : which;
    const fingerY = track([
      [0, heights[2] ?? 0],
      [0.08, heights[0] ?? 0],
      [0.26, heights[1] ?? 0],
      [0.44, heights[2] ?? 0],
    ])(t);
    const actor: Pose = { x: home.actor.x + 4 * press, y: home.actor.y, rot: 6 };
    const target: Pose = {
      x: home.target.x + 12 * press,
      y: home.target.y,
      sx: 1 - 0.1 * press,
      sy: 1 + 0.04 * press,
      rot: 14 * press * (last === 1 ? -1 : 1),
    };
    const annoyed = bump(t, 0.62, 0.98);
    return {
      actor,
      target,
      front:
        place(pointingHand(), { x: 184 + 22 * press, y: fingerY }) +
        place(sweat(), { x: target.x + r * 0.8, y: target.y - r * 0.7, alpha: annoyed }),
      labels: [
        press > 0.05
          ? { x: 232 + 24 * last, y: 44 + 12 * (last % 2), scale: 0.6 + 0.5 * press }
          : null,
      ],
    };
  },
};

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

const highfive: ActionScene = {
  frames: 22,
  delay: 55,
  background: ['#fff1a8', '#ffb347'],
  labels: [{ text: 'HIGH FIVE!', size: 34, fill: '#ffffff', outline: '#a34a00' }],
  frame(t) {
    const clap = 0.44;
    const up = track([
      [0, 0],
      [0.1, 0],
      [clap, 1, ease.outBack],
      [0.62, 1],
      [0.86, 0, ease.inOutQuad],
    ])(t);
    const jump = bump(t, 0.14, 0.7);
    const actor: Pose = {
      x: home.actor.x + 14 * up,
      y: home.actor.y - 16 * jump,
      rot: 6 * up,
    };
    const target: Pose = {
      x: home.target.x - 14 * up,
      y: home.target.y - 16 * jump,
      rot: -6 * up,
    };
    const meet = { x: 180, y: 42 };
    const size = 0.85;
    // Each hand rises from beside its avatar to meet the other's above them.
    const side = (pose: Pose, dir: 1 | -1) => {
      const hand = {
        x: lerp(pose.x + dir * (r + 14), meet.x - dir * 15, up),
        y: lerp(pose.y + 10, meet.y, up),
      };
      const shoulder = { x: pose.x + dir * r * 0.62, y: pose.y - r * 0.5 };
      const wrist = { x: hand.x, y: hand.y + 34 };
      return (
        arm(
          shoulder,
          { x: lerp(shoulder.x, wrist.x, 0.5) + dir * 10, y: Math.min(shoulder.y, wrist.y) - 6 },
          wrist,
        ) +
        place(openHand(), {
          x: hand.x,
          y: hand.y,
          rot: dir * lerp(70, 14, up),
          scale: size,
          sx: dir,
        })
      );
    };
    const visible = progress(up, 0.02, 0.25);
    const impact = bump(t, clap - 0.02, clap + 0.24);
    const sparkles = [0, 1, 2, 3, 4, 5]
      .map((k) => {
        const angle = (Math.PI * 2 * k) / 6 + 0.3;
        const p = progress(t, clap, clap + 0.3);
        if (p <= 0 || p >= 1) return '';
        return place(sparkle(9), {
          x: meet.x + Math.cos(angle) * (24 + 50 * p),
          y: meet.y - 10 + Math.sin(angle) * (16 + 34 * p),
          scale: Math.sin(Math.PI * p) * 1.2,
        });
      })
      .join('');
    const limbs =
      visible > 0
        ? `<g opacity="${visible.toFixed(2)}">${side(actor, 1)}${side(target, -1)}</g>`
        : '';
    return {
      actor,
      target,
      back: place(burst(40, '#ffffff'), { x: meet.x, y: meet.y - 12, scale: impact }),
      front: limbs + sparkles,
      labels: [{ x: 180, y: 196, scale: impact }],
    };
  },
};

const bite: ActionScene = {
  frames: 22,
  delay: 55,
  background: ['#ffd1dc', '#c86bfa'],
  labels: [{ text: 'CHOMP!', size: 44, fill: '#ffffff', outline: '#5b1a6e' }],
  frame(t) {
    const chomp = 0.42;
    const actor: Pose = {
      x: track([
        [0, 100],
        [0.24, 92, ease.outQuad],
        [0.38, 160, ease.inQuad],
        [0.62, 160],
        [0.86, 100, ease.inOutQuad],
      ])(t),
      y: home.actor.y,
      rot: 14 * bump(t, 0.24, 0.86),
    };
    const shake = bump(t, chomp, 0.78);
    const target: Pose = {
      x: home.target.x + wiggle(t, 10, 4) * shake + 8 * shake,
      y: home.target.y,
      rot: -12 * shake,
    };
    const open = track([
      [0.2, 1],
      [0.36, 1],
      [chomp, 0, ease.inQuad],
      [0.5, 0.3],
      [0.56, 0],
      [0.66, 0.2],
    ])(t);
    const jawAlpha = track([
      [0.2, 0],
      [0.28, 1],
      [0.62, 1],
      [0.72, 0],
    ])(t);
    const marks = track([
      [chomp, 0],
      [chomp + 0.04, 1],
      [0.82, 1],
      [0.97, 0],
    ])(t);
    const toothMarks = Array.from({ length: 5 }, (_, k) => {
      const a = Math.PI * (0.65 + 0.14 * k);
      return `<ellipse cx="${(Math.cos(a) * 14).toFixed(1)}" cy="${(Math.sin(a) * 10 - 4).toFixed(1)}" rx="2.6" ry="3.6" fill="#b3123f"/>`;
    }).join('');
    return {
      actor,
      target,
      front:
        place(`<g>${toothMarks}</g>`, {
          x: target.x - r * 0.45,
          y: target.y - 6,
          rot: target.rot,
          alpha: marks * 0.8,
        }) +
        place(jaws(open), { x: actor.x + r + 6, y: actor.y + 4, alpha: jawAlpha, rot: actor.rot }) +
        place(sweat(), { x: target.x + r * 0.82, y: target.y - r * 0.72, alpha: shake }),
      labels: [{ x: 256, y: 34, scale: 1.05 * bump(t, chomp - 0.02, chomp + 0.3) }],
    };
  },
};

const tickle: ActionScene = {
  frames: 24,
  delay: 50,
  background: ['#c9f7ff', '#5fb8ff'],
  labels: [
    { text: 'hehe', size: 30, fill: '#ffffff', outline: '#1d4f8a' },
    { text: 'haha!', size: 34, fill: '#ffffff', outline: '#1d4f8a' },
  ],
  frame(t) {
    const giggle = 0.6 + 0.4 * Math.abs(Math.sin(4 * Math.PI * t));
    const actor: Pose = { x: home.actor.x + 4, y: home.actor.y, rot: 6 + wiggle(t, 2, 3) };
    const target: Pose = {
      x: home.target.x + wiggle(t, 8, 3),
      y: home.target.y + wiggle(t, 4, 2),
      sy: 1 + wiggle(t, 4, 0.04),
      rot: wiggle(t, 8, 9),
    };
    const sweep = wiggle(t, 3, 1);
    const featherPose = {
      x: 128 + wiggle(t, 6, 6),
      y: 120 + 34 * sweep,
      rot: -18 * sweep + wiggle(t, 6, 12),
      scale: 1.2,
    };
    const first = bump(t, 0.02, 0.48);
    const second = bump(t, 0.5, 0.98);
    return {
      actor,
      target,
      front: cheeks(target, 0.85) + place(feather(), featherPose),
      labels: [
        first > 0.1 ? { x: 300, y: 48, scale: first * giggle } : null,
        second > 0.1 ? { x: 222, y: 36, scale: second * giggle } : null,
      ],
    };
  },
};

export const actionScenes: Record<ActionName, ActionScene> = {
  hug,
  cuddle,
  kiss,
  slap,
  punch,
  bonk,
  poke,
  highfive,
  bite,
  tickle,
};

const squeezed: GifTuning = { dither: 0, interFrameMaxError: 32, effort: 4 };

/**
 * The actions' ladder. Their flat cartoon frames quantise well at a lower encoder effort, which
 * halves the encode time (the largest part of a render), so even the first rung uses it.
 */
export const actionLadder: readonly DrawnStep[] = [
  { scale: 1, tuning: { effort: 4 } },
  { scale: 1, tuning: squeezed },
  { scale: 0.75, tuning: squeezed },
  { scale: 0.75, tuning: squeezed, halve: true },
];

/** An action as a looping GIF of the actor's and the target's avatars, through the drawn ladder. */
export function renderAction(
  action: ActionName,
  avatars: readonly [Buffer | null, Buffer | null],
  options: { signal?: AbortSignal; maxBytes?: number } = {},
): Promise<DrawnResult> {
  return encodeDrawn((scale) => drawScene(actionScenes[action], avatars, scale, options.signal), {
    ...options,
    steps: actionLadder,
  });
}
