import { paramName } from '../../imaging/effect-params.js';
import { effectFamilies, effectNames, effectRegistry } from '../../imaging/effect-registry.js';
import { maxPipeSteps } from '../../imaging/pipe.js';
import { pipeSeparator } from '../../imaging/pipe-args.js';
import { andList, type HelpPageContent, type HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '✨',
  label: 'Effects',
  description: 'Every image effect by family, the values some take, and chaining them',
  summary: (prefix) =>
    `${effectNames.length} effects for images and GIFs, e.g. \`${prefix}deepfry\`, \`${prefix}spin\` or \`${prefix}tint blue\`, or several at once with \`${prefix}pipe\``,
  aliases: [...effectNames, 'effect', 'pipe', 'chain'],
  page,
};

/** Every effect by family, from the registry, one line each: `**Mirror:** haah, waaw, ...`. */
function effectFamilyLines(): string {
  return Object.entries(effectFamilies)
    .flatMap(([family, label]) => {
      const names = effectNames.filter((name) => effectRegistry[name].family === family);
      return names.length === 0 ? [] : [`**${label}:** ${names.join(', ')}`];
    })
    .join('\n');
}

/**
 * The effects that take a value, one entry each, but a family whose every effect takes the same
 * kind of value (all warps take a strength) as one: `` `?swirl [strength]` and every other warp ``.
 */
function valuedEffects(prefix: string): string[] {
  return Object.entries(effectFamilies).flatMap(([family, label]) => {
    const names = effectNames.filter((name) => effectRegistry[name].family === family);
    const params = names.map((name) => effectRegistry[name].param);
    const first = names[0];
    const shared = params[0] && paramName(params[0]);
    if (first && shared && names.length > 2 && params.every((p) => p && paramName(p) === shared)) {
      return [`\`${prefix}${first} [${shared}]\` and every other ${label.toLowerCase()}`];
    }
    return names.flatMap((name) => {
      const { param } = effectRegistry[name];
      return param ? [`\`${prefix}${name} [${paramName(param)}]\``] : [];
    });
  });
}

/** `/pipe`: several effects chained, with examples written with the pipe separator. */
function pipeSection(prefix: string): string {
  const chain = (...steps: string[]) => `\`${prefix}pipe ${steps.join(` ${pipeSeparator} `)}\``;
  return [
    '### 🔗 Pipe',
    `\`/pipe\` or \`${prefix}pipe <effect> [value] ${pipeSeparator} <effect> [value]...\` chains up to ${maxPipeSteps} effects, each changing what the one before made, e.g. ${chain('deepfry', 'swirl 5', 'speed')}. \`/pipe\` completes the last effect as you type.`,
    `An effect can come twice (${chain('speed', 'speed')} plays it faster still), and a moving one turns a still image into a GIF for the effects after it: ${chain('spin', 'rainbow')}.`,
  ].join('\n');
}

function page(prefix: string): HelpPageContent {
  const valued = valuedEffects(prefix);
  const gifOnly = effectNames.filter((name) => effectRegistry[name].needsAnimation);
  const needsGif = gifOnly.length > 0 ? `, and ${andList(gifOnly)} need a GIF` : '';
  return {
    title: '# ✨ Effects',
    body: [
      [
        `\`/effect\` or \`${prefix}effect <name> [value] [link | @user]\` (or just \`${prefix}<name>\`) changes an image, GIF or avatar. Attach one, paste a link, name a user, or **reply** to an image, e.g. \`${prefix}deepfry\` or \`${prefix}spin @user\`. \`/effect\` suggests the effects and their values as you type.`,
      ].join('\n'),
      ['### By family', effectFamilyLines()].join('\n'),
      [
        '### Values',
        `Some take a value after the name (left out, a default is used): ${valued.join(', ')}, e.g. \`${prefix}tint blue\`, \`${prefix}tint #ff8800\`, \`${prefix}swirl 10\` or \`${prefix}rotate -90\`.`,
        `\`uncaption\` cuts off a caption bar${needsGif}. The moving ones and the warps turn a still image into a short looping GIF.`,
      ].join('\n'),
      pipeSection(prefix),
      '-# Large images may be resized and large animations may lose frames.',
    ],
  };
}
