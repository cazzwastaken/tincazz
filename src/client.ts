import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ApplicationCommandRegistries,
  container,
  LogLevel,
  RegisterBehavior,
  SapphireClient,
} from '@sapphire/framework';
import { GatewayIntentBits, Options, Partials } from 'discord.js';
import type { Env } from './config/env.js';
import { moderationRequest } from './features/moderation/rest.js';
import { guildPrefix } from './features/settings/prefix.js';
import { RedactingLogger } from './logger.js';

const logLevels: Record<Env['LOG_LEVEL'], LogLevel> = {
  trace: LogLevel.Trace,
  debug: LogLevel.Debug,
  info: LogLevel.Info,
  warn: LogLevel.Warn,
  error: LogLevel.Error,
  fatal: LogLevel.Fatal,
};

/**
 * Bounds on what discord.js keeps in memory. Its defaults hold 200 messages per channel for as
 * long as the process runs, which grows with every channel the bot can see.
 *
 * Only messages are limited. Members are not: the join gate, anti-nuke and the join listener read
 * `guild.members.cache` as the current membership, so an evicted member would look like one who
 * left. The periodic jobs keep that cache small instead, by paging the member list without caching.
 *
 * A message must stay cached for a while: the edit log needs the text from before the edit, and
 * discord.js only has it for a cached message. One day matches the raw-event snapshots that back
 * the delete log (`messageSnapshotLimits.ttlMs`), so both logs cover the same period. Nothing reads
 * `channel.messages.cache` for older messages: reactions, giveaways and Hall of Fame use raw events
 * or fetch, and deletes of uncached cards arrive through `Partials.Message`.
 */
export const cacheLimits = {
  /** Newest messages kept per channel. Never 0: the edit log needs the cached original. */
  messagesPerChannel: 100,
  /** Seconds since a message was sent or last edited before it is dropped from the cache. */
  messageLifetimeSeconds: 86_400,
  /** Seconds between sweeps for messages past their lifetime. */
  messageSweepIntervalSeconds: 3_600,
} as const;

export function createClient(env: Env) {
  // Guild commands update instantly; global ones can take up to an hour to propagate.
  ApplicationCommandRegistries.setDefaultGuildIds(env.DEV_GUILD_ID ? [env.DEV_GUILD_ID] : null);
  ApplicationCommandRegistries.setDefaultBehaviorWhenNotIdentical(RegisterBehavior.BulkOverwrite);

  const client = new SapphireClient({
    defaultPrefix: env.COMMAND_PREFIX,
    // A server's own prefix (`/settings prefix`) replaces the default there; DMs use the default.
    // Sapphire checks an @-mention of the bot before this, so mentions (and AI chat) are untouched.
    fetchPrefix: (message) => {
      try {
        return guildPrefix(container.db, message.guildId, env.COMMAND_PREFIX);
      } catch {
        // No database yet (or one closing on shutdown): the default still runs commands.
        return env.COMMAND_PREFIX;
      }
    },
    // Required for prefix commands: this loads the listeners that turn messages into command runs.
    loadMessageCommandListeners: true,
    // Redacts Discord request bodies and tokens from every logged error, the framework's too.
    logger: { instance: new RedactingLogger(logLevels[env.LOG_LEVEL]) },
    // Never ping anyone by default; a command that needs to must opt in per message.
    allowedMentions: { parse: [], repliedUser: false },
    rest: { makeRequest: moderationRequest() },
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.AutoModerationExecution,
      // Privileged: must also be enabled in the Developer Portal (Bot -> Message Content Intent).
      GatewayIntentBits.MessageContent,
      // Privileged: enable in the Developer Portal (Bot -> Server Members Intent). Needed for joins, leaves and member fetches.
      GatewayIntentBits.GuildMembers,
    ],
    // So guildMemberRemove fires for members that were not cached (for example after a restart),
    // and messageDelete fires for a honeypot card that is not cached (for example after a restart).
    partials: [Partials.GuildMember, Partials.Message],
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: cacheLimits.messagesPerChannel,
    }),
    sweepers: {
      ...Options.DefaultSweeperSettings,
      messages: {
        interval: cacheLimits.messageSweepIntervalSeconds,
        lifetime: cacheLimits.messageLifetimeSeconds,
      },
    },
  });

  // Load commands/ and listeners/ relative to this file, so it works from both src/ (tsx) and dist/.
  client.stores.registerPath(dirname(fileURLToPath(import.meta.url)));

  return client;
}
