import { DefaultRestOptions, type RESTOptions, type ResponseLike } from 'discord.js';
import { antinukeAuditPrefix } from '../antinuke/config.js';

export const moderationAuditPrefix = 'Tincazz case #';
// Case writes, and anti-nuke's role removals and restores.
const encodedPrefixes = [moderationAuditPrefix, antinukeAuditPrefix].map(encodeURIComponent);

/**
 * Keep Discord's shared REST queue and 429 handling, but never replay an uncertain case write or
 * anti-nuke role write.
 */
export function moderationRequest(
  request: RESTOptions['makeRequest'] = DefaultRestOptions.makeRequest,
): RESTOptions['makeRequest'] {
  return (url, options) => {
    // The REST manager adds this exact header when resolving RequestData.reason.
    const headers = options.headers;
    const reason = headers && 'X-Audit-Log-Reason' in headers && headers['X-Audit-Log-Reason'];
    if (
      typeof reason !== 'string' ||
      !encodedPrefixes.some((prefix) => reason.startsWith(prefix))
    ) {
      return request(url, options);
    }
    return once(request, url, options);
  };
}

async function once(
  request: RESTOptions['makeRequest'],
  url: string,
  options: Parameters<RESTOptions['makeRequest']>[1],
) {
  let response: ResponseLike;
  try {
    response = await request(url, options);
  } catch (cause) {
    // The library retries AbortError and ECONNRESET by inspecting the name/code/message.
    throw new Error('Discord did not confirm the moderation request', { cause });
  }
  if (response.status >= 500 && response.status < 600) {
    const { body } = response;
    if (body) {
      if ('cancel' in body) void body.cancel().catch(() => undefined);
      else body.destroy();
    }
    throw new Error(`Discord did not confirm the moderation request (HTTP ${response.status})`);
  }
  return response;
}
