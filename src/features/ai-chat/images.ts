import { checkUrl } from '../imaging/index.js';
import { aiChat } from './config.js';

/** The parts of an attachment the feature reads. */
export interface ImageAttachment {
  name?: string | null;
  url?: string | null;
  contentType?: string | null;
  size?: number | null;
}

const types = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Whether an attachment is a picture the model may be shown: a known type, small, on Discord's CDN. */
export function isShowableImage(file: ImageAttachment): boolean {
  if (!file.url || !file.contentType) return false;
  if (!types.has(file.contentType.split(';')[0]?.trim().toLowerCase() ?? '')) return false;
  if (file.size !== undefined && file.size !== null && file.size > aiChat.vision.maxBytes) {
    return false;
  }
  const checked = checkUrl(file.url);
  return checked.ok && checked.kind === 'media';
}

/** The URLs of the pictures to show the model, at most `aiChat.vision.maxImages`, in order. */
export function pickImages(...lists: Iterable<ImageAttachment>[]): string[] {
  const urls: string[] = [];
  for (const list of lists) {
    for (const file of list) {
      if (urls.length >= aiChat.vision.maxImages) return urls;
      if (isShowableImage(file) && file.url) urls.push(file.url);
    }
  }
  return urls;
}

/**
 * A line naming the attachments the model was not given (every file that is not among the `shown` pictures or the `readNames`),
 * so a question about "this" never reads as a question about nothing.
 */
export function unreadableNote(
  files: Iterable<ImageAttachment>,
  shown: readonly string[] = [],
  readNames: readonly string[] = [],
): string | undefined {
  const names = [...files]
    .filter((file) => !(file.url && shown.includes(file.url)))
    .filter((file) => !(file.name && readNames.includes(file.name)))
    .map((file) => file.name)
    .filter((name): name is string => !!name);
  return names.length > 0 ? `[attachments you cannot see: ${names.join(', ')}]` : undefined;
}
