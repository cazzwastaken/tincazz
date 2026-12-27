import { container } from '@sapphire/framework';
import {
  ApplicationIntegrationType,
  type ContainerBuilder,
  type MessageCreateOptions,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import type { ModEvent } from '../logs/index.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { lockMember, unlockMember } from '../moderation/member-locks.js';
import {
  clearOwnBanPurge,
  forgetOwnDelete,
  markOwnBanPurge,
  markOwnDelete,
} from '../moderation/own-deletes.js';
import { banProblem } from './bannable.js';
import { honeypotDm, honeypotExemptDm } from './cards.js';
import { honeypotConfig } from './config.js';
import { classifyAuthor } from './decide.js';
import { takeDm } from './dm-budget.js';
import { finish, guardKey, tryBegin, tryNotify } from './guard.js';
import { honeypot, incrementKicks } from './store.js';

export interface HoneypotMember {
  joinedTimestamp: number | null;
  permissions: { has(permission: bigint): boolean };
  roles: { highest: { position: number } };
}

export interface HoneypotGuild {
  id: string;
  name: string;
  ownerId: string;
  members: { me: HoneypotMember | null; fetch(userId: string): Promise<HoneypotMember> };
  bans: {
    create(
      userId: string,
      options: { deleteMessageSeconds: number; reason: string },
    ): Promise<unknown>;
    remove(userId: string, reason: string): Promise<unknown>;
    fetch(options: { user: string; force: boolean }): Promise<unknown>;
  };
}

export interface HoneypotUser {
  id: string;
  bot: boolean;
  createdTimestamp: number;
  send(options: MessageCreateOptions): Promise<unknown>;
}

export interface HoneypotMessage {
  id: string;
  guildId: string | null;
  channelId: string;
  webhookId: string | null;
  system: boolean;
  author: HoneypotUser;
  /**
   * Set on an app's reply to a command or button: `user` is the member who used it, and the owners
   * say where the app was installed for that use (the server's ID, the authorizing user's ID, or
   * both).
   */
  interactionMetadata?: {
    user: HoneypotUser;
    authorizingIntegrationOwners: Partial<Record<ApplicationIntegrationType, string>>;
  } | null;
  member: HoneypotMember | null;
  guild: HoneypotGuild | null;
  delete(): Promise<unknown>;
  react(emoji: string): Promise<unknown>;
}

export interface TriggerDeps {
  db: DbOrTx;
  botUserId: string;
  now(): number;
  log(guildId: string, event: ModEvent): void;
  refreshCard(guildId: string): void;
  /** Defaults to `honeypotConfig.dmTimeoutMs`. */
  dmTimeoutMs?: number;
}

export type TriggerOutcome = 'ignored' | 'busy' | 'failed' | 'softbanned';

export const banRequestFailed = 'the ban request failed';
export const memberBusy = 'a moderation action for them was already running';
export const alreadyBanned = 'they were already banned, and that ban was left in place';
export const banUnchecked = "I couldn't check whether they were already banned";
export const memberUnchecked =
  "I couldn't check whether they're staff (Discord didn't return the member)";

/**
 * The member behind a message when it isn't cached (or the message's member is an app's).
 * Unknown Member means they left (`null`); any other failure is `undefined`, so the caller can't
 * mistake a moderator for a plain member when Discord is down.
 */
async function fetchCulprit(
  guild: HoneypotGuild,
  userId: string,
): Promise<HoneypotMember | null | undefined> {
  try {
    return await guild.members.fetch(userId);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return code === RESTJSONErrorCodes.UnknownMember ? null : undefined;
  }
}

/** Whether the user is banned right now; undefined when Discord did not say. */
async function isBanned(guild: HoneypotGuild, userId: string): Promise<boolean | undefined> {
  try {
    await guild.bans.fetch({ user: userId, force: true });
    return true;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return code === RESTJSONErrorCodes.UnknownBan ? false : undefined;
  }
}

async function deleteMessage(message: HoneypotMessage): Promise<boolean> {
  markOwnDelete(message.channelId, message.id);
  try {
    await message.delete();
    return true;
  } catch (error) {
    // A refused delete removed nothing; don't hide a subsequent delete by someone else.
    if (classifyDiscordError(error) === 'refused') forgetOwnDelete(message.channelId, message.id);
    return false;
  }
}

/**
 * Whether the app answered only through `userId`'s own install, never the server's. The owners
 * name who authorized the install (`UserInstall` is that user's ID), while the metadata's `user` is
 * who triggered the interaction: on a button of someone else's app message they differ, and the
 * presser did not choose the app that posted.
 */
export function userInstalledOnly(
  owners: Partial<Record<ApplicationIntegrationType, string>>,
  userId: string,
): boolean {
  return (
    owners[ApplicationIntegrationType.UserInstall] === userId &&
    owners[ApplicationIntegrationType.GuildInstall] == null
  );
}

/**
 * Who a honeypot message counts against: its author, or for the reply of an app the member
 * installed on their own account (a user-installed app spamming for a hijacked account) to their
 * own command or button, that member. `viaApp` is then the app, whose message the ban wipe does
 * not remove. A server-installed bot's replies stay the bot's (ignored like any bot message), and
 * so do the replies of an app someone else installed (a member pressing a button on another
 * user's app message), and this bot's own messages are always its own.
 */
export function honeypotCulprit(
  message: Pick<HoneypotMessage, 'author' | 'interactionMetadata'>,
  botUserId: string,
): { user: HoneypotUser; viaApp?: string } {
  const { author, interactionMetadata } = message;
  if (
    author.bot &&
    author.id !== botUserId &&
    interactionMetadata &&
    userInstalledOnly(interactionMetadata.authorizingIntegrationOwners, interactionMetadata.user.id)
  ) {
    return { user: interactionMetadata.user, viaApp: author.id };
  }
  return { user: author };
}

/** Sends the DM, giving up after `timeoutMs`; true only when the send resolved first. */
async function sendDm(user: HoneypotUser, dm: ContainerBuilder, timeoutMs: number) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    const sent = (async () => {
      await user.send({
        components: [dm],
        flags: MessageFlags.IsComponentsV2,
      });
      return true;
    })().catch(() => false);
    return await Promise.race([sent, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Softbans whoever posts in the guild's honeypot channel (or used an app that posted there): DM,
 * ban with a one hour message wipe, unban at once, count the kick and log it. Someone already
 * banned stays banned. Exempt people get a
 * DM and reaction. Never throws.
 */
export async function handleHoneypotMessage(
  message: HoneypotMessage,
  deps: TriggerDeps,
): Promise<TriggerOutcome> {
  try {
    const { guildId, guild } = message;
    if (guildId === null || guild === null) {
      return 'ignored';
    }
    // A thread's channelId is the thread, so threads under the honeypot are ignored too.
    if (honeypot(deps.db, guildId).channelId !== message.channelId) {
      return 'ignored';
    }

    const { user: author, viaApp } = honeypotCulprit(message, deps.botUserId);
    const automated = {
      isBot: author.bot,
      // An app's reply to an interaction is sent through its webhook.
      isWebhook: viaApp === undefined && message.webhookId !== null,
      isSystem: message.system,
      isSelf: author.id === deps.botUserId || message.author.id === deps.botUserId,
    };
    // Webhooks, system messages and bots (an app's reply that does not count against its
    // installer included) are ignored whoever they are: decided before any member lookup, which
    // for a webhook would be a 404 on every message.
    if (classifyAuthor({ ...automated, isStaff: false, isOwner: false }) === 'ignore') {
      return 'ignored';
    }
    // On an app's message, `message.member` is the app's, not the culprit's.
    const fetched =
      (viaApp === undefined ? message.member : null) ?? (await fetchCulprit(guild, author.id));
    // Undefined only when the member couldn't be checked: fails closed below.
    const unchecked = fetched === undefined;
    const member = fetched ?? null;

    const decision = classifyAuthor({
      ...automated,
      isStaff: member?.permissions.has(honeypotConfig.staffPermission) ?? false,
      isOwner: guild.ownerId === author.id,
    });
    if (decision === 'ignore') {
      return 'ignored';
    }
    const dmTimeoutMs = deps.dmTimeoutMs ?? honeypotConfig.dmTimeoutMs;
    if (decision === 'notify') {
      // Its own per-member cooldown, outside the raid budget: staff posting there must never use up
      // the DMs meant for the accounts being softbanned.
      const notify = tryNotify(guardKey(guildId, author.id), deps.now());
      await Promise.all([
        notify ? sendDm(author, honeypotExemptDm(guild.name), dmTimeoutMs) : undefined,
        // Discord decides whether the bot can add this reaction in the channel.
        Promise.resolve()
          .then(() => message.react(honeypotConfig.emoji))
          .catch(() => undefined),
      ]);
      return 'ignored';
    }

    const key = guardKey(guildId, author.id);
    const claim = tryBegin(key, deps.now());
    if (!claim.begun) {
      // In flight, softbanned or failed: the account is already handled (and logged once), but a
      // ban wipe may never come (failed, or a burst before it) or has already passed (a quick
      // rejoin). Keep the channel clean without flooding the mod log.
      await deleteMessage(message);
      return 'busy';
    }

    let outcome: 'softbanned' | 'failed' = 'failed';
    try {
      const failed = async (reason: string): Promise<'failed'> => {
        const messageDeleted = await deleteMessage(message);
        deps.log(guildId, {
          type: 'honeypot_failed',
          userId: author.id,
          channelId: message.channelId,
          reason,
          messageDeleted,
        });
        return 'failed';
      };

      if (unchecked) {
        return await failed(memberUnchecked);
      }

      const me = guild.members.me;
      const problem = banProblem({
        botCanBan: me?.permissions.has(PermissionFlagsBits.BanMembers) ?? false,
        targetIsOwner: guild.ownerId === author.id,
        targetHighest: member?.roles.highest.position,
        botHighest: me?.roles.highest.position ?? -1,
      });
      if (problem !== undefined) {
        return await failed(problem);
      }

      // The same guard as the moderation commands and the timed ban timer: the softban's unban must never undo a ban
      // staff are placing on this member right now.
      if (!lockMember(guildId, author.id)) {
        return await failed(memberBusy);
      }
      try {
        // Skipped once the bot-wide DM budget is spent (a raid).
        const dmSent =
          takeDm(deps.now()) && (await sendDm(author, honeypotDm(guild.name), dmTimeoutMs));

        // Staff or another bot may have banned them while the DM was sent: banning them again would
        // succeed, and the unban would then lift that ban. Checked as late as possible.
        const banned = await isBanned(guild, author.id);
        if (banned !== false) {
          return await failed(banned ? alreadyBanned : banUnchecked);
        }

        // The one hour wipe is the bot's own deletion: keep it out of the message logs.
        markOwnBanPurge(guildId, author.id);
        const softbanned = await Promise.resolve()
          .then(() =>
            guild.bans.create(author.id, {
              deleteMessageSeconds: honeypotConfig.deleteMessageSeconds,
              reason: honeypotConfig.banReason,
            }),
          )
          .then(
            () => true,
            (error: unknown) => {
              // A refused ban wipes nothing. An unconfirmed one may have, so its marker stays.
              if (classifyDiscordError(error) === 'refused') clearOwnBanPurge(guildId, author.id);
              return false;
            },
          );
        if (!softbanned) {
          return await failed(banRequestFailed);
        }

        const unbanFailed = await Promise.resolve()
          .then(() => guild.bans.remove(author.id, honeypotConfig.unbanReason))
          .then(
            () => false,
            () => true,
          );

        incrementKicks(deps.db, guildId, deps.now());
        outcome = 'softbanned';
        deps.refreshCard(guildId);
        // The wipe removes the member's own messages, not the app's.
        const appMessageDeleted = viaApp === undefined ? true : await deleteMessage(message);
        deps.log(guildId, {
          type: 'honeypot_kick',
          userId: author.id,
          channelId: message.channelId,
          createdAt: author.createdTimestamp,
          joinedAt: member?.joinedTimestamp ?? undefined,
          dmSent,
          unbanFailed,
          ...(viaApp === undefined ? {} : { viaApp: { appId: viaApp, appMessageDeleted } }),
        });
        return 'softbanned';
      } finally {
        unlockMember(guildId, author.id);
      }
    } finally {
      finish(key, deps.now(), outcome);
    }
  } catch (error) {
    container.logger.warn('Honeypot: could not handle a message', error);
    return 'failed';
  }
}
