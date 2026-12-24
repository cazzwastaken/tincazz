import { Events, Listener } from '@sapphire/framework';

// The gateway's connection events, one log line each. None repeats while the connection is
// healthy; `features/health/watchdog.ts` restarts the bot when it stays down.

export class ShardDisconnectListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatewayDisconnect', event: Events.ShardDisconnect });
  }

  public override run(event: { code: number }, shardId: number) {
    this.container.logger.error(
      `Gateway shard ${shardId} closed with code ${event.code} and will not reconnect`,
    );
  }
}

export class ShardReconnectingListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatewayReconnecting', event: Events.ShardReconnecting });
  }

  public override run(shardId: number) {
    this.container.logger.warn(`Gateway shard ${shardId} lost its connection, reconnecting`);
  }
}

export class ShardResumeListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatewayResume', event: Events.ShardResume });
  }

  public override run(shardId: number, replayedEvents: number) {
    this.container.logger.info(
      `Gateway shard ${shardId} resumed (${replayedEvents} events replayed)`,
    );
  }
}

export class ShardReadyListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatewayReady', event: Events.ShardReady });
  }

  public override run(shardId: number) {
    this.container.logger.info(`Gateway shard ${shardId} is ready`);
  }
}

export class ShardErrorListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatewayError', event: Events.ShardError });
  }

  public override run(error: Error, shardId: number) {
    this.container.logger.warn(`Gateway shard ${shardId} connection error`, error);
  }
}

export class InvalidatedListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatewayInvalidated', event: Events.Invalidated });
  }

  public override run() {
    this.container.logger.error('The gateway session was invalidated');
  }
}
