import { type Client, Events, Status } from 'discord.js';

/**
 * How long the gateway may stay not ready before the bot gives up and exits, and how often that
 * is checked. Five minutes is far longer than a reconnect (seconds) or a start (under a minute),
 * and the count starts as the watchdog does, just before login, so a start that hangs is covered
 * too.
 */
export const gatewayWatchdog = { maxDownMs: 5 * 60_000, everyMs: 15_000 } as const;

/**
 * Whether the gateway is connected right now. `client.ws.status` alone cannot tell: discord.js
 * sets it to ready once and never changes it again, while each shard's status follows its
 * connection (connecting, identifying, resuming, ready).
 */
export function gatewayReady(client: Client): boolean {
  const { ws } = client;
  if (Reflect.get(ws, 'destroyed') === true || ws.status !== Status.Ready) return false;
  const shards = [...ws.shards.values()];
  return shards.length > 0 && shards.every((shard) => shard.status === Status.Ready);
}

/**
 * Calls `onDead` once, with the reason, when the gateway cannot come back by itself: it has not
 * been ready for `maxDownMs` without a break (a stuck reconnect), a shard closed with a code
 * discord.js does not reconnect from, or the session was invalidated. The caller shuts down and
 * exits non-zero, so the container's restart policy starts a fresh bot; Docker restarts a
 * container that exits, never one that is only unhealthy.
 *
 * Down time is counted in checks, not wall-clock time, so a suspended machine or a clock change
 * cannot trip it. Returns the stop function: a graceful shutdown calls it before it closes the
 * gateway, so closing never counts as an outage.
 */
export function startGatewayWatchdog(client: Client, onDead: (reason: string) => void): () => void {
  let downChecks = 0;
  const stop = (): void => {
    clearInterval(timer);
    client.off(Events.ShardDisconnect, onDisconnect);
    client.off(Events.Invalidated, onInvalidated);
  };
  const die = (reason: string): void => {
    stop();
    onDead(reason);
  };
  const onDisconnect = (event: { code: number }): void =>
    die(`the gateway closed with code ${event.code} and will not reconnect`);
  const onInvalidated = (): void => die('the gateway session was invalidated');
  const timer = setInterval(() => {
    downChecks = gatewayReady(client) ? 0 : downChecks + 1;
    if (downChecks * gatewayWatchdog.everyMs >= gatewayWatchdog.maxDownMs) {
      die(`the gateway has not been ready for ${gatewayWatchdog.maxDownMs / 1000} s`);
    }
  }, gatewayWatchdog.everyMs);
  timer.unref();
  client.on(Events.ShardDisconnect, onDisconnect);
  client.on(Events.Invalidated, onInvalidated);
  return stop;
}
