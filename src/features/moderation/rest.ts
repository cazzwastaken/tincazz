import { DefaultRestOptions, type RESTOptions, type ResponseLike } from 'discord.js';
import { antinukeAuditPrefix } from '../antinuke/config.js';
import { appealNoncePrefix } from '../appeals/custom-ids.js';

export const moderationAuditPrefix = 'Tincazz case #';
// Case writes, and anti-nuke's role removals and restores.
const encodedPrefixes = [moderationAuditPrefix, antinukeAuditPrefix].map(encodeURIComponent);

/**
 * Keep Discord's shared REST queue and 429 handling, but never replay an uncertain case write,
 * anti-nuke role write or appeal card creation.
 */
export function moderationRequest(
  request: RESTOptions['makeRequest'] = DefaultRestOptions.makeRequest,
): RESTOptions['makeRequest'] {
  return (url, options) => {
    // The REST manager adds this exact header when resolving RequestData.reason.
    const headers = options.headers;
    const reason = headers && 'X-Audit-Log-Reason' in headers && headers['X-Audit-Log-Reason'];
    // Appeal messages mark their JSON nonce, not an audit log header.
    const appealPost =
      options.method === 'POST' &&
      url.endsWith('/messages') &&
      typeof options.body === 'string' &&
      options.body.includes(`"nonce":"${appealNoncePrefix}`);
    return appealPost ||
      (typeof reason === 'string' && encodedPrefixes.some((prefix) => reason.startsWith(prefix)))
      ? once(request, url, options)
      : request(url, options);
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
