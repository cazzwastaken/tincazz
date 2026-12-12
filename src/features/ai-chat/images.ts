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

/** An embed's pictures as discord.js gives them; the proxy URL is on Discord's own hosts. */
export interface EmbedPicture {
  image?: { url?: string | null; proxyURL?: string | null } | null;
  thumbnail?: { url?: string | null; proxyURL?: string | null } | null;
}

/** A sticker as discord.js gives it (`format` is `StickerFormatType`, 3 being Lottie). */
export interface StickerPicture {
  url: string;
  format: number;
}

/** What of a message can hold pictures: its attachments, link previews and stickers. */
export interface PictureHolder {
  attachments?: { values(): Iterable<ImageAttachment> };
  embeds?: readonly EmbedPicture[];
  stickers?: { values(): Iterable<StickerPicture> };
}

/** Lottie stickers are animation scripts, not pictures. */
const lottie = 3;

/** An allowlisted media URL (Discord, Tenor, Giphy), or undefined. */
function allowedMedia(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  const checked = checkUrl(url);
  return checked.ok && checked.kind === 'media' ? url : undefined;
}

/**
 * The pictures of one message, in order: attachments, then link previews (Discord's proxy of the
 * image, or the image itself when its host is allowlisted), then stickers. Only allowlisted hosts
 * are ever returned, so a link preview of any other site is skipped, never fetched.
 */
export function messagePictures(message: PictureHolder): string[] {
  const urls = pickImages(message.attachments?.values() ?? []);
  for (const embed of message.embeds ?? []) {
    for (const part of [embed.image, embed.thumbnail]) {
      const url = allowedMedia(part?.proxyURL) ?? allowedMedia(part?.url);
      if (url) urls.push(url);
    }
  }
  for (const sticker of message.stickers?.values() ?? []) {
    if (sticker.format === lottie) continue;
    const url = allowedMedia(sticker.url);
    if (url) urls.push(url);
  }
  return urls;
}

/** The pictures of several messages together, without repeats, at most `aiChat.vision.maxImages`. */
export function pickPictures(...messages: (PictureHolder | undefined)[]): string[] {
  const urls = new Set<string>();
  for (const message of messages) {
    if (!message) continue;
    for (const url of messagePictures(message)) {
      if (urls.size >= aiChat.vision.maxImages) return [...urls];
      urls.add(url);
    }
  }
  return [...urls];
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
