import { ApplicationCommandRegistries, RegisterBehavior } from '@sapphire/framework';
import {
  GatewayIntentBits,
  GuildMemberManager,
  LimitedCollection,
  MessageManager,
  Partials,
  UserManager,
} from 'discord.js';
import { describe, expect, it } from 'vitest';
import { cacheLimits, createClient } from '../src/client.js';
import { messageSnapshotLimits } from '../src/features/moderation/message-snapshots.js';
import { testEnv } from './support/env.js';

describe('createClient', () => {
  it('registers the ping and gamba commands and ready listener', async () => {
    const client = createClient(testEnv);
    await client.stores.load();

    expect([...client.stores.get('commands').keys()]).toContain('ping');
    expect([...client.stores.get('commands').keys()]).toContain('gamba');
    expect([...client.stores.get('listeners').keys()]).toContain('ready');
  });

  it('loads both error listeners', async () => {
    const client = createClient(testEnv);
    await client.stores.load();

    const listeners = [...client.stores.get('listeners').keys()];
    expect(listeners).toContain('ChatInputCommandErrorReply');
    expect(listeners).toContain('InteractionHandlerErrorReply');
  });

  it('wires up prefix message commands', async () => {
    const client = createClient(testEnv);
    await client.stores.load();

    // Without loadMessageCommandListeners, Sapphire never turns messages into command runs.
    expect([...client.stores.get('listeners').keys()]).toContain('CoreMessageCreate');
  });

  it('requests the Server Members intent', () => {
    const client = createClient(testEnv);

    expect(client.options.intents.has(GatewayIntentBits.GuildMembers)).toBe(true);
    expect(client.options.partials).toContain(Partials.GuildMember);
  });

  it('receives deletes of uncached messages', () => {
    expect(createClient(testEnv).options.partials).toContain(Partials.Message);
  });

  it('bounds the message cache, and keeps enough of it for the edit log', () => {
    const { makeCache } = createClient(testEnv).options;
    const cacheOf = (manager: unknown) =>
      makeCache?.(manager as never, Object as never, {} as never);

    const messages = cacheOf(MessageManager);
    expect(messages).toBeInstanceOf(LimitedCollection);
    expect((messages as LimitedCollection<string, unknown>).maxSize).toBe(
      cacheLimits.messagesPerChannel,
    );
    // The edit log reads the message as it was from this cache: 0 would silence it.
    expect(cacheLimits.messagesPerChannel).toBeGreaterThanOrEqual(50);
    expect(cacheLimits.messagesPerChannel).toBeLessThan(200);
  });

  it('never limits or sweeps members and users', () => {
    const { makeCache, sweepers } = createClient(testEnv).options;

    // `guild.members.cache` is read as the current membership (join gate, anti-nuke).
    for (const manager of [GuildMemberManager, UserManager]) {
      const cache = makeCache?.(manager as never, Object as never, {} as never);
      expect(cache).toBeDefined();
      expect(cache).not.toBeInstanceOf(LimitedCollection);
    }
    expect(sweepers?.guildMembers).toBeUndefined();
    expect(sweepers?.users).toBeUndefined();
  });

  it('sweeps old messages, no sooner than the delete log keeps its snapshots', () => {
    const { sweepers } = createClient(testEnv).options;

    expect(sweepers?.messages).toEqual({
      interval: cacheLimits.messageSweepIntervalSeconds,
      lifetime: cacheLimits.messageLifetimeSeconds,
    });
    expect(cacheLimits.messageLifetimeSeconds * 1000).toBeGreaterThanOrEqual(
      messageSnapshotLimits.ttlMs,
    );
    // discord.js's own default, which a `sweepers` option would otherwise replace.
    expect(sweepers?.threads).toEqual({ interval: 3600, lifetime: 14400 });
  });

  it('does not ping anyone by default', () => {
    const client = createClient(testEnv);

    expect(client.options.allowedMentions).toEqual({ parse: [], repliedUser: false });
  });

  it('registers slash commands to DEV_GUILD_ID when set', () => {
    createClient({ ...testEnv, DEV_GUILD_ID: '123456789012345678' });

    expect(ApplicationCommandRegistries.getDefaultGuildIds()).toEqual(['123456789012345678']);
    expect(ApplicationCommandRegistries.getDefaultBehaviorWhenNotIdentical()).toBe(
      RegisterBehavior.BulkOverwrite,
    );
  });

  it('registers slash commands globally without DEV_GUILD_ID', () => {
    createClient({ ...testEnv, DEV_GUILD_ID: '123456789012345678' });
    createClient(testEnv);

    expect(ApplicationCommandRegistries.getDefaultGuildIds()).toBeFalsy();
  });
});
