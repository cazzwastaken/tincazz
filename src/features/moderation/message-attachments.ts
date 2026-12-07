import { container } from '@sapphire/framework';
import { readCapped, sniffImage } from '../imaging/fetch.js';
import { checkUrl } from '../imaging/urls.js';

const maxUploadBytes = 8 * 1024 ** 2;
const maxCacheBytes = 32 * 1024 ** 2;
const maxDownloads = 4;
const maxAgeMs = 24 * 60 * 60_000;

export interface LoggedAttachment {
  id: string;
  name: string;
  size: number;
  url: string;
  proxyUrl?: string;
}

export interface MessageLogFile {
  name: string;
  attachment: Buffer;
  image?: boolean;
  spoiler?: boolean;
}

interface AttachmentCache {
  pending: Map<string, Promise<Buffer | undefined>>;
  saved: Map<string, { data: Buffer; expires: number }>;
  bytes: number;
}

declare module '@sapphire/pieces' {
  interface Container {
    moderationAttachmentCache?: AttachmentCache;
  }
}

function attachmentCache(): AttachmentCache {
  container.moderationAttachmentCache ??= { pending: new Map(), saved: new Map(), bytes: 0 };
  return container.moderationAttachmentCache;
}

async function download(file: LoggedAttachment): Promise<Buffer | undefined> {
  const signal = AbortSignal.timeout(5_000);
  for (const url of new Set([file.url, file.proxyUrl])) {
    if (!url) continue;
    const check = checkUrl(url);
    if (
      !check.ok ||
      !['cdn.discordapp.com', 'media.discordapp.net'].includes(check.url.hostname) ||
      !/^\/attachments\/\d+\/\d+\//u.test(check.url.pathname)
    )
      continue;
    try {
      const response = await fetch(check.url.href, { redirect: 'manual', signal });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const data = await readCapped(response, file.size);
      if (data.length === file.size) return data;
    } catch {
      // Try the Discord proxy if the original is already gone or inaccessible.
    }
  }
}

function saveAttachment(file: LoggedAttachment): Promise<Buffer | undefined> | undefined {
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maxUploadBytes) return;
  const cache = attachmentCache();
  const now = Date.now();
  for (const [id, entry] of cache.saved) {
    if (entry.expires > now) break;
    cache.bytes -= entry.data.length;
    cache.saved.delete(id);
  }
  const saved = cache.saved.get(file.id);
  if (saved) return Promise.resolve(saved.data);
  const pending = cache.pending.get(file.id);
  if (pending || cache.pending.size >= maxDownloads) return pending;

  const result = download(file).then((data) => {
    cache.pending.delete(file.id);
    if (!data) return;
    for (const [id, entry] of cache.saved) {
      if (cache.bytes + data.length <= maxCacheBytes && cache.saved.size < 1_000) break;
      cache.bytes -= entry.data.length;
      cache.saved.delete(id);
    }
    cache.saved.set(file.id, { data, expires: Date.now() + maxAgeMs });
    cache.bytes += data.length;
    return data;
  });
  cache.pending.set(file.id, result);
  return result;
}

/** Start retaining files while their original message is still available. */
export function rememberMessageAttachments(files: readonly LoggedAttachment[]): void {
  for (const file of files) void saveAttachment(file);
}

function uploadName(file: LoggedAttachment): string {
  const spoiler = file.name.startsWith('SPOILER_');
  const name = (spoiler ? file.name.slice(8) : file.name).replace(/[^\w.-]/gu, '_');
  return `${spoiler ? 'SPOILER_' : ''}${file.id}-${name.slice(-100) || 'attachment'}`;
}

export async function messageLogAttachments(
  attachments: readonly LoggedAttachment[],
  evidence: MessageLogFile[],
  canUpload: boolean,
): Promise<{ files: MessageLogFile[]; missing: string[] }> {
  if (!canUpload) {
    return { files: [], missing: [...evidence, ...attachments].map(({ name }) => name) };
  }
  const files = [...evidence];
  let remaining = maxUploadBytes - files.reduce((sum, file) => sum + file.attachment.length, 0);
  const missing: string[] = [];
  for (const file of attachments) {
    const data =
      files.length < 10 && file.size <= remaining ? await saveAttachment(file) : undefined;
    if (!data) {
      missing.push(file.name);
      continue;
    }
    files.push({
      name: uploadName(file),
      attachment: data,
      image: sniffImage(data) !== null,
      spoiler: file.name.startsWith('SPOILER_'),
    });
    remaining -= data.length;
  }
  return { files, missing };
}
