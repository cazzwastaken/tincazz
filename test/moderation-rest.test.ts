import { REST, type RESTOptions, Routes } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { antinukeAuditPrefix } from '../src/features/antinuke/config.js';
import { appealNoncePrefix } from '../src/features/appeals/custom-ids.js';
import {
  ModerationDispatchRefused,
  moderationRequest,
  withModerationDispatch,
} from '../src/features/moderation/rest.js';

const target = Routes.guildBan('100000000000000001', '100000000000000002');
const reason = 'Tincazz case #1 (100000000000000003): Spam';

function testRest() {
  const transport = vi.fn<RESTOptions['makeRequest']>();
  const rest = new REST({ makeRequest: moderationRequest(transport), offset: 0 }).setToken('test');
  return { rest, transport };
}

describe('moderation REST retries', () => {
  it('does not repeat a write after a server error or dropped connection', async () => {
    const server = testRest();
    server.transport.mockResolvedValueOnce(new Response(null, { status: 502 }));
    server.transport.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(server.rest.put(target, { reason })).rejects.toThrow('HTTP 502');
    expect(server.transport).toHaveBeenCalledOnce();

    const connection = testRest();
    connection.transport.mockRejectedValueOnce(new Error('read ECONNRESET'));
    connection.transport.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(connection.rest.put(target, { reason })).rejects.toThrow('did not confirm');
    expect(connection.transport).toHaveBeenCalledOnce();
  });

  it('does not repeat an anti-nuke role write either', async () => {
    const { rest, transport } = testRest();
    transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
    transport.mockResolvedValue(new Response(null, { status: 204 }));
    const route = Routes.guildMemberRole('100000000000000001', '100000000000000002', '3');
    await expect(
      rest.delete(route, { reason: `${antinukeAuditPrefix}: quarantine` }),
    ).rejects.toThrow('HTTP 503');
    expect(transport).toHaveBeenCalledOnce();
  });

  it('does not repeat an appeal card creation after an uncertain response', async () => {
    const { rest, transport } = testRest();
    transport.mockResolvedValueOnce(new Response(null, { status: 502 }));
    transport.mockResolvedValue(Response.json({ id: 'example' }));
    const route = Routes.channelMessages('100000000000000001');
    const nonce = `${appealNoncePrefix}${'0'.repeat(18)}`;
    await expect(rest.post(route, { body: { nonce, enforce_nonce: true } })).rejects.toThrow(
      'HTTP 502',
    );
    expect(transport).toHaveBeenCalledOnce();
  });

  it('keeps safe startup read retries and rate-limited moderation writes working', async () => {
    const { rest, transport } = testRest();
    transport.mockResolvedValueOnce(new Response(null, { status: 502 }));
    transport.mockResolvedValueOnce(Response.json({ shards: 1 }));
    await expect(rest.get(Routes.gatewayBot())).resolves.toEqual({ shards: 1 });
    expect(transport).toHaveBeenCalledTimes(2);

    transport.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '0.001' } }),
    );
    transport.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await rest.put(target, { reason });
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('does not replay a rate-limited expiry write against a possibly replaced ban', async () => {
    const { rest, transport } = testRest();
    transport.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '0.001' } }),
    );
    transport.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(
      withModerationDispatch({ retryRateLimit: false }, () => rest.delete(target, { reason })),
    ).rejects.toBeInstanceOf(ModerationDispatchRefused);
    expect(transport).toHaveBeenCalledOnce();
  });
});
