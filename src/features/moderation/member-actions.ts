import type { Guild, GuildMember } from 'discord.js';
import { auditReason, type ModerationCase } from './cases.js';
import { classifyDiscordError } from './discord-errors.js';
import type { MemberWriteAction } from './member-authority.js';
import type { DmAction, DmChoice } from './member-notify.js';
import { clearOwnBanPurge, markOwnBanPurge } from './own-deletes.js';

/** A validated request to change a member's record, before any lookup in Discord. */
export type Mutation = {
  targetId: string;
  reason: string;
  /** Undefined when the member is not to be DMed. */
  dm: DmChoice | undefined;
  /** Staff's own `notify` option, when they set it: an explicit `false` beats every default. */
  notify?: boolean;
  /** The reason override, even when a warning itself opted out of DMs. */
  includeReason?: boolean;
  /** Staff set `include-reason` although no DM is to be sent, so the reply says it had no effect. */
  unusedIncludeReason: boolean;
  /** The timeout length, or how long a timed ban lasts; 0 for a permanent ban and other actions. */
  durationMs: number;
  deleteHours: number;
} & (
  | { action: 'revoke-warning'; relatedCaseId: number }
  | { action: Exclude<MemberWriteAction, 'revoke-warning'> }
);

/** The Discord write for a reserved case. */
export type DiscordWrite = (entry: ModerationCase) => Promise<unknown>;

export const notMember = 'That user is not a member of this server.';

interface ActionSpec {
  /** The option holding the staff text. */
  input: 'reason' | 'text';
  /** Whether the staff text must be given. */
  textRequired: boolean;
  /** The reply once the case is applied, naming the target. */
  applied: (who: string, entry: ModerationCase) => string;
  /** The DM this action can send the member; notes never send one. */
  dm?: DmAction;
  /** Kicks and bans DM before the write: a bot can't DM someone it no longer shares a server with. */
  notifyFirst?: boolean;
  /**
   * The Discord write for this action, a refusal to show staff, or undefined for a case that only
   * lives in the database. `member` is null when Discord confirmed the user is not in the server.
   */
  write(
    guild: Guild,
    request: Mutation,
    member: GuildMember | null,
  ): DiscordWrite | string | undefined;
}

/** Warnings and notes only live in the case store, so they work for users who left too. */
const recordOnly = () => undefined;

/** Everything that differs between member actions, so each one is described in one place. */
export const memberActions: Record<MemberWriteAction, ActionSpec> = {
  warn: {
    input: 'reason',
    textRequired: true,
    applied: (who) => `Warned ${who}.`,
    dm: 'warn',
    write: recordOnly,
  },
  'revoke-warning': {
    input: 'reason',
    textRequired: false,
    applied: (who) => `Revoked the warning for ${who}. Both cases remain in history.`,
    write: () => undefined,
  },
  note: {
    input: 'text',
    textRequired: true,
    applied: (who) => `Added a staff note for ${who}.`,
    write: recordOnly,
  },
  kick: {
    input: 'reason',
    textRequired: false,
    applied: (who) => `Kicked ${who}.`,
    dm: 'kick',
    notifyFirst: true,
    write: (_guild, _request, member) => {
      if (!member) return notMember;
      return (entry) => member.kick(auditReason(entry));
    },
  },
  ban: {
    input: 'reason',
    textRequired: false,
    applied: (who, entry) =>
      entry.expiresAt === null
        ? `Banned ${who}.`
        : `Banned ${who} until <t:${Math.floor(entry.expiresAt / 1000)}:f>.`,
    dm: 'ban',
    notifyFirst: true,
    write: (guild, request, member) => (entry) => {
      const options = {
        reason: auditReason(entry),
        deleteMessageSeconds: request.deleteHours * 3600,
      };
      if (request.deleteHours === 0) {
        return member ? member.ban(options) : guild.bans.create(request.targetId, options);
      }
      markOwnBanPurge(guild.id, request.targetId);
      const ban = member ? member.ban(options) : guild.bans.create(request.targetId, options);
      return ban.catch((error: unknown) => {
        // A refused ban wipes nothing. An unconfirmed one may have, so its marker stays.
        if (classifyDiscordError(error) === 'refused') {
          clearOwnBanPurge(guild.id, request.targetId);
        }
        throw error;
      });
    },
  },
  unban: {
    input: 'reason',
    textRequired: false,
    applied: (who) => `Unbanned ${who}.`,
    write: (guild, request, member) => {
      if (member) return 'That user is already in this server and is not banned.';
      return (entry) => guild.bans.remove(request.targetId, auditReason(entry));
    },
  },
  timeout: {
    input: 'reason',
    textRequired: false,
    applied: (who) => `Timed out ${who}.`,
    dm: 'timeout',
    write: (_guild, _request, member) => {
      if (!member) return notMember;
      return (entry) => member.disableCommunicationUntil(entry.expiresAt, auditReason(entry));
    },
  },
  untimeout: {
    input: 'reason',
    textRequired: false,
    applied: (who) => `Removed the timeout for ${who}.`,
    write: (_guild, _request, member) => {
      if (!member) return notMember;
      if ((member.communicationDisabledUntilTimestamp ?? 0) <= Date.now()) {
        return 'That member is not timed out. No case was recorded.';
      }
      return (entry) => member.disableCommunicationUntil(entry.expiresAt, auditReason(entry));
    },
  },
};
