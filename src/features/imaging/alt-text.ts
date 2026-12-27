import { effectInfo } from './effect-registry.js';
import type { ImageOperation } from './render.js';
import type { TemplateOp } from './templates/ops.js';

// The alt text of produced images. Fixed words only: never the text, names or links people gave.

export const avatarAlt = 'Profile picture';
export const quoteAlt = 'Quote card of a message';
export const conversationAlt = 'Quote card of a conversation';

function templateAlt(op: TemplateOp): string {
  switch (op.kind) {
    case 'triggered':
      return 'Shaking image with a triggered banner';
    case 'wanted':
      return 'Image on a wanted poster';
    case 'jail':
      return 'Image behind jail bars';
    case 'rip':
      return 'Image on a gravestone';
    case 'watermark':
      return `Image with a watermark: ${op.style}`;
    case 'frame':
      return `Image in a frame: ${op.style}`;
  }
}

/** The alt text of an image made with `op`. */
export function imageAlt(op: ImageOperation): string {
  switch (op.kind) {
    case 'gif':
      return 'Image converted to a GIF';
    case 'bubble':
      return 'Image with a speech bubble';
    case 'caption':
      return 'Image with a caption';
    case 'greentext':
      return 'Greentext story with an image';
    case 'effect':
      return `Image with an effect: ${effectInfo[op.effect].label}`;
    case 'pipe':
      return `Image with effects: ${op.steps.map(({ effect }) => effectInfo[effect].label).join(', ')}`;
    case 'motivate':
      return 'Image on a motivational poster';
    case 'meme':
      return 'Image with meme text';
    case 'petpet':
      return 'Hand petting an image';
    case 'template':
      return templateAlt(op.template);
  }
}
