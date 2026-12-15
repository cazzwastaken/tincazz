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
} from './sprites.js';
import { type ActionScene, drawScene, type Pose, squashed, stage } from './stage.js';

/**
 * One declarative scene per action. Time `t` runs 0 to 1 over a loop; every scene ends where it
 * starts so the GIF loops without a jump.
 */

const r = stage.avatar / 2;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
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
  frames: 22,
  delay: 60,
  background: ['#ffb3c7', '#ff7aa2'],
  frame(t) {
    const together = track([
      [0, 0],
      [0.24, 1, ease.outBack],
      [0.78, 1],
      [1, 0, ease.inOutQuad],
    ])(t);
    const squeeze = bump(t, 0.3, 0.52) + bump(t, 0.52, 0.74);
    const actor: Pose = {
      x: home.actor.x + 48 * together,
      y: home.actor.y - 2 * squeeze,
      sx: 1 - 0.08 * squeeze,
      sy: 1 + 0.05 * squeeze,
      rot: 12 * together,
    };
    const target: Pose = {
      x: home.target.x - 40 * together,
      y: home.target.y - 2 * squeeze,
      sx: 1 - 0.08 * squeeze,
      sy: 1 + 0.05 * squeeze,
      rot: -8 * together,
    };
    // Both of the actor's arms reach out from its shoulders and close round the target's back:
    // one over its head, one under it, hands meeting on its far side.
    const close = ease.inOutQuad(progress(together, 0.25, 1));
    const shoulderTop = { x: actor.x + r * 0.45, y: actor.y - r * 0.62 };
    const shoulderLow = { x: actor.x + r * 0.5, y: actor.y + r * 0.58 };
    const backX = target.x + r * 0.78 - 3 * squeeze;
    const handTop = {
      x: lerp(actor.x + r + 30, backX, close),
      y: lerp(actor.y - 34, target.y - 16, close),
    };
    const handLow = {
      x: lerp(actor.x + r + 30, backX - 4, close),
      y: lerp(actor.y + 26, target.y + 22, close),
    };
    const arms =
      arm(
        shoulderTop,
        { x: lerp(handTop.x - 10, target.x, close), y: target.y - r - 22 * close },
        handTop,
      ) +
      arm(
        shoulderLow,
        { x: lerp(handLow.x - 10, target.x, close), y: target.y + r + 16 * close },
        handLow,
      );
    return {
      actor,
      target,
      targetOnTop: true,
      front:
        arms +
        cheeks(target, together) +
        cheeks(actor, together * 0.8) +
        risingHearts(t, (actor.x + target.x) / 2, 58, 0.26, 0.95, 4),
    };
  },
};

const cuddle: ActionScene = {
  frames: 16,
  delay: 80,
  background: ['#c7b3ff', '#ff9ec4'],
  frame(t) {
    // They rock together twice a loop and snuggle in on each rock; a heart pops between them.
    const rock = wiggle(t, 2, 1);
    const squeeze = Math.max(bump(t, 0.06, 0.4), bump(t, 0.56, 0.9));
    const actor: Pose = {
      x: 146 + 8 * rock + 6 * squeeze,
      y: 118 - 5 * squeeze,
      sx: 1 - 0.06 * squeeze,
      sy: 1 + 0.05 * squeeze,
      rot: 14 + 10 * rock,
    };
    const target: Pose = {
      x: 222 + 8 * rock - 6 * squeeze,
      y: 118 - 5 * squeeze + 3 * rock,
      sx: 1 - 0.06 * squeeze,
      sy: 1 + 0.05 * squeeze,
      rot: -14 + 10 * rock,
    };
    const between = { x: (actor.x + target.x) / 2, y: 54 };
    const popped = Math.max(bump(t, 0.12, 0.46), bump(t, 0.62, 0.96));
    const twinkle = [0, 1, 2, 3]
      .map((k) => {
        const p = (t * 2 + k / 4) % 1;
        return place(sparkle(7), {
          x: [64, 306, 100, 276][k] ?? 0,
          y: [50, 58, 30, 28][k] ?? 0,
          scale: Math.sin(Math.PI * p),
          rot: 90 * p,
        });
      })
      .join('');
    return {
      actor,
      target,
      targetOnTop: true,
      front:
        cheeks(actor, 0.7 + 0.3 * squeeze) +
        cheeks(target, 0.7 + 0.3 * squeeze) +
        place(blanket(260, 6 * rock), { x: 184, y: 164 }) +
        place(heart(30), {
          x: between.x,
          y: between.y - 6 * popped,
          scale: 0.4 + 0.8 * ease.outBack(popped),
          alpha: Math.min(1, popped * 2),
          rot: 8 * rock,
        }) +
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
    const hit = 0.42;
    const lunge = bump(t, 0.2, 0.64);
    const actor: Pose = {
      x: home.actor.x + 18 * lunge,
      y: home.actor.y,
      rot: track([
        [0, 0],
        [0.26, -10, ease.outQuad],
        [hit, 14, ease.inQuad],
        [0.7, 8],
        [0.92, 0],
      ])(t),
    };
    const recoil = track([
      [hit, 0],
      [hit + 0.05, 1, ease.outQuad],
      [0.64, 0.85],
      [0.92, 0, ease.outBack],
    ])(t);
    const target: Pose = {
      x: home.target.x + 34 * recoil,
      y: home.target.y - 4 * recoil,
      sx: 1 - 0.1 * bump(t, hit, hit + 0.14),
      rot: 30 * recoil,
    };
    // The actor's arm winds back and up, then swings across into the target's cheek.
    const swing = track([
      [0, 0],
      [0.26, -1, ease.outQuad],
      [hit, 1, ease.inQuad],
      [0.6, 1],
      [0.9, 0, ease.inOutQuad],
    ])(t);
    // From the actor's right edge, so the arm never crosses its face.
    const shoulder = { x: actor.x + r * 0.88, y: actor.y + 2 };
    const rest = { x: actor.x + r + 18, y: actor.y + 24 };
    const raised = { x: actor.x + r * 0.6, y: actor.y - r - 26 };
    const cheek = { x: target.x - r - 6, y: target.y - 4 };
    const hand =
      swing < 0
        ? { x: lerp(rest.x, raised.x, -swing), y: lerp(rest.y, raised.y, -swing) }
        : {
            x: lerp(rest.x, cheek.x, swing),
            y: lerp(rest.y, cheek.y, swing) - 30 * bump(swing, 0, 1),
          };
    const handRot = swing < 0 ? lerp(60, -20, -swing) : lerp(60, 100, swing);
    const swipe = bump(t, 0.3, hit + 0.04);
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
      back: place(burst(48, '#ffffff'), { x: 204, y: 112, scale: impact, rot: 12 }),
      front:
        place(handprint(), {
          x: target.x - 12,
          y: target.y + 4,
          rot: (target.rot ?? 0) - 10,
          alpha: print,
          scale: 1.1,
        }) +
        place(speedLines(60, swipe), { x: hand.x - 26, y: hand.y + 4, alpha: swipe }) +
        arm(shoulder, { x: (shoulder.x + hand.x) / 2, y: Math.min(shoulder.y, hand.y) - 8 }, hand) +
        place(openHand(), { x: hand.x, y: hand.y, rot: handRot, scale: 1.05 }),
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
    // Held forward, raised (never past the top edge) and brought down on the target's head.
    const angle = track([
      [0, -22],
      [0.3, -40, ease.outQuad],
      [hit, 12, ease.inCubic],
      [hit + 0.06, 4, ease.outQuad],
      [0.66, 4],
      [0.9, -22, ease.inOutQuad],
    ])(t);
    const hop = bump(t, 0.24, 0.6);
    const actor: Pose = {
      x: home.actor.x + 12 * hop,
      y: home.actor.y - 8 * hop,
      rot: -6 * bump(t, 0.1, 0.36) + 8 * hop,
    };
    const squish = track([
      [hit, 1],
      [hit + 0.04, 0.62, ease.outQuad],
      [0.64, 0.66],
      [0.86, 1, ease.outElastic],
    ])(t);
    const target = squashed(home.target, squish);
    const pivot = { x: 168 + 6 * hop, y: 84 + 4 * hop };
    const hand = { x: pivot.x, y: pivot.y + 4 };
    const impact = bump(t, hit - 0.01, hit + 0.22);
    return {
      actor,
      target,
      back: place(burst(38, '#ffffff'), { x: 250, y: 96, scale: impact }),
      front:
        arm({ x: actor.x + r * 0.6, y: actor.y - 8 }, { x: actor.x + 50, y: 92 }, hand) +
        place(mallet(), { x: pivot.x, y: pivot.y, rot: angle, scale: 0.72 }) +
        dizzy(target, t, bump(t, 0.5, 0.96)),
      labels: [{ x: 300, y: 40, scale: 1.05 * impact }],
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

const highfive: ActionScene = {
  frames: 20,
  delay: 55,
  background: ['#fff1a8', '#ffb347'],
  labels: [{ text: 'HIGH FIVE!', size: 34, fill: '#ffffff', outline: '#a34a00' }],
  frame(t) {
    const clap = 0.42;
    // Each raises a hand beside its head, then both swing in and meet palm to palm between them.
    const swing = track([
      [0, 0],
      [0.14, 0],
      [clap, 1, ease.inCubic],
      [0.66, 1],
      [0.92, 0, ease.inOutQuad],
    ])(t);
    const jump = bump(t, 0.16, 0.72);
    const actor: Pose = {
      x: home.actor.x + 12 * swing,
      y: home.actor.y - 14 * jump,
      rot: 8 * swing,
    };
    const target: Pose = {
      x: home.target.x - 12 * swing,
      y: home.target.y - 14 * jump,
      rot: -8 * swing,
    };
    const meet = { x: 180, y: 76 };
    const knock = bump(t, clap, clap + 0.14);
    const side = (pose: Pose, dir: 1 | -1) => {
      const raised = { x: pose.x + dir * (r - 4), y: pose.y - r - 28 };
      const hand = {
        x: lerp(raised.x, meet.x - dir * (20 + 3 * knock), swing),
        y: lerp(raised.y, meet.y, swing),
      };
      const shoulder = { x: pose.x + dir * r * 0.62, y: pose.y - r * 0.25 };
      const wrist = { x: hand.x - dir * 4, y: hand.y + 30 };
      return (
        arm(shoulder, { x: shoulder.x + dir * 14, y: (shoulder.y + wrist.y) / 2 }, wrist) +
        place(openHand(), {
          x: hand.x,
          y: hand.y,
          rot: dir * lerp(-12, 10, swing),
          scale: 0.8,
          sx: dir,
        })
      );
    };
    const impact = bump(t, clap - 0.02, clap + 0.26);
    const sparkles = [0, 1, 2, 3, 4, 5]
      .map((k) => {
        const angle = (Math.PI * 2 * k) / 6 + 0.3;
        const p = progress(t, clap, clap + 0.3);
        if (p <= 0 || p >= 1) return '';
        return place(sparkle(9), {
          x: meet.x + Math.cos(angle) * (30 + 46 * p),
          y: meet.y - 6 + Math.sin(angle) * (22 + 30 * p),
          scale: Math.sin(Math.PI * p) * 1.2,
        });
      })
      .join('');
    return {
      actor,
      target,
      back: place(burst(44, '#ffffff', 12), { x: meet.x, y: meet.y - 6, scale: impact }),
      front: side(actor, 1) + side(target, -1) + sparkles,
      labels: [{ x: 180, y: 22, scale: impact }],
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
 * The actions' ladder. Their flat cartoon frames quantise well at a low encoder effort and without
 * dithering (which only speckled the avatars), the largest part of a render, so even the first
 * rung uses both.
 */
export const actionLadder: readonly DrawnStep[] = [
  { scale: 1, tuning: { effort: 2, dither: 0 } },
  { scale: 1, tuning: squeezed },
  { scale: 0.75, tuning: squeezed },
  { scale: 0.75, tuning: squeezed, halve: true },
];

/** An action as a looping GIF of the actor's and the target's avatars, through the drawn ladder. */
export function renderAction(
  action: ActionName,
  avatars: readonly [Buffer | null, Buffer | null],
  options: {
    signal?: AbortSignal;
    /** the job's deadline (`performance.now()` ms): each encode stops there */
    deadline?: number;
    maxBytes?: number;
    /** name tags under the avatars, already checked against the fonts (`cardName`) */
    names?: readonly [string | null, string | null];
  } = {},
): Promise<DrawnResult> {
  const draw = (scale: number) =>
    drawScene(actionScenes[action], avatars, scale, options.signal, options.names);
  return encodeDrawn(draw, {
    ...options,
    steps: actionLadder,
  });
}
