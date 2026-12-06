import { AsyncLocalStorage } from 'node:async_hooks';
import { container } from '@sapphire/framework';
import { DefaultRestOptions, type RESTOptions, type ResponseLike } from 'discord.js';
import { antinukeAuditPrefix } from '../antinuke/config.js';
import { appealNoncePrefix } from '../appeals/custom-ids.js';

export const moderationAuditPrefix = 'Tincazz case #';
// Case writes, and anti-nuke's role removals and restores.
const encodedPrefixes = [moderationAuditPrefix, antinukeAuditPrefix].map(encodeURIComponent);

interface ModerationDispatchPolicy {
  allow?: (url: string, method: string | undefined) => boolean;
  retryRateLimit?: false;
}

class DispatchRefused extends Error {}

declare module '@sapphire/pieces' {
  interface Container {
    moderationDispatch?: {
      policy: AsyncLocalStorage<ModerationDispatchPolicy>;
      Refused: typeof DispatchRefused;
    };
  }
}

// Sapphire pieces and the client can load the feature through different module instances.
container.moderationDispatch ??= {
  policy: new AsyncLocalStorage(),
  Refused: DispatchRefused,
};
const dispatch = container.moderationDispatch;

/** A policy or Discord confirmed that this request did not run. */
export const ModerationDispatchRefused = dispatch.Refused;

/** Applies to the actual REST attempt, not when a request joins the Discord queue. */
export function withModerationDispatch<T>(policy: ModerationDispatchPolicy, run: () => T): T {
  return dispatch.policy.run(policy, run);
}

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
    const policy = dispatch.policy.getStore();
    if (policy?.allow?.(url, options.method) === false) {
      throw new ModerationDispatchRefused('The moderation request is no longer valid');
    }
    const noRetry =
      appealPost ||
      (typeof reason === 'string' && encodedPrefixes.some((prefix) => reason.startsWith(prefix)));
    return noRetry || policy?.retryRateLimit === false
      ? once(request, url, options, policy?.retryRateLimit)
      : request(url, options);
  };
}

async function once(
  request: RESTOptions['makeRequest'],
  url: string,
  options: Parameters<RESTOptions['makeRequest']>[1],
  retryRateLimit?: false,
) {
  let response: ResponseLike;
  try {
    response = await request(url, options);
  } catch (cause) {
    // The library retries AbortError and ECONNRESET by inspecting the name/code/message.
    throw new Error('Discord did not confirm the moderation request', { cause });
  }
  const limited = response.status === 429 && retryRateLimit === false;
  if (limited || (response.status >= 500 && response.status < 600)) {
    const { body } = response;
    if (body) {
      if ('cancel' in body) void body.cancel().catch(() => undefined);
      else body.destroy();
    }
    if (limited) throw new ModerationDispatchRefused('Discord rate-limited the moderation request');
    throw new Error(`Discord did not confirm the moderation request (HTTP ${response.status})`);
  }
  return response;
}
