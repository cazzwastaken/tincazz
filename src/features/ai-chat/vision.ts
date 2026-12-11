import sharp from 'sharp';
import { checkUrl, downloadBytes, sniffImage } from '../imaging/index.js';
import { aiChat } from './config.js';

/** A picture ready for the model: the inline data URL, and the Discord URL it came from. */
export interface InlinePicture {
  source: string;
  dataUrl: string;
}

/**
 * One picture as the model receives it: downloaded through the imaging allowlist (every redirect
 * hop rechecked, the byte cap on the decoded body), checked to really be an image by its bytes, and
 * re-encoded as a JPEG no larger than `aiChat.vision.maxSide` (first frame of an animation, any
 * transparency on white). Sending the bytes, not the URL, means the provider never has to reach
 * Discord's CDN, and the decode is bounded (`limitInputPixels`), so a crafted file cannot blow up.
 */
export async function inlinePicture(url: string, fetcher: typeof fetch): Promise<InlinePicture> {
  const check = checkUrl(url);
  if (!check.ok || check.kind !== 'media') throw new Error('not allowed');
  const bytes = await downloadBytes(check, {
    fetch: fetcher,
    maxBytes: aiChat.vision.maxBytes,
    timeoutMs: aiChat.vision.timeoutMs,
  });
  if (sniffImage(bytes) === null) throw new Error('not an image');
  const jpeg = await sharp(bytes, {
    limitInputPixels: aiChat.vision.maxInputPixels,
    animated: false,
  })
    .rotate()
    .resize({
      width: aiChat.vision.maxSide,
      height: aiChat.vision.maxSide,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: aiChat.vision.jpegQuality })
    .toBuffer();
  return { source: url, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}` };
}

/**
 * The pictures that could be loaded, in order; one that fails (gone, too big, not an image, a
 * download error) is simply left out, and nothing about it is logged but the count.
 */
export async function inlinePictures(
  urls: readonly string[],
  fetcher: typeof fetch,
): Promise<{ loaded: InlinePicture[]; failed: number }> {
  const settled = await Promise.allSettled(urls.map((url) => inlinePicture(url, fetcher)));
  const loaded = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  return { loaded, failed: urls.length - loaded.length };
}
