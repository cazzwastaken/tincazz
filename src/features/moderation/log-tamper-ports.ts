import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type ContainerBuilder,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { type LogKind, logKinds } from '../logs/config.js';
import { logChannelId } from '../settings/store.js';

export const logTamperLimits = {
  /** How long to wait for Discord's audit log to catch up with the delete event. */
  auditDelayMs: 2_000,
  /** How many audit entries to read for a match. */
  auditLimit: 50,
  /** Audit entries may slightly predate their gateway event because the two clocks are independent. */
  auditSkewMs: 15_000,
  /** An entry already visible at event time is only this delete when it is almost simultaneous. */
  auditBaselineSkewMs: 1_000,
  /** How long an attributed audit entry is remembered, so a second delete cannot take it again. */
  claimTtlMs: 5 * 60_000,
  /** How many attributed audit entries one server remembers at once. */
  maxClaims: 200,
  /** Deletes of one author's messages in a channel this close together share one audit entry. */
  contentionWindowMs: 2_000,
  /**
   * How long a server's admin roster is reused: one log message deleted after another would
   * otherwise fetch every member of a large server each time.
   */
  rosterTtlMs: 60_000,
  /** How many members one roster request asks for (Discord's most). */
  rosterPageSize: 1_000,
  /** How many recent deletes are remembered per server, channel and author. */
  maxRecentDeletes: 100,
  /** The largest text display Discord takes. */
  maxCardLength: 4_000,
  /** How many deleted messages a bulk alert lists. */
  maxBulkDetails: 5,
  /** How much of one message's text a bulk alert shows. */
  bulkDetailLength: 120,
  /** How much of one message's text a single alert shows. */
  singleDetailLength: 3_200,
  /**
   * After a server's alert, later deletions are collected this long into one summary; a burst
   * that goes on gets a summary per window.
   */
  burstWindowMs: 30_000,
  /** How many deleted messages a summary shows the text of. */
  maxSummarySamples: 3,
  /** How many original authors a summary tracks by ID; the rest are only counted. */
  maxSummaryAuthors: 10,
  /** How many deleters a summary names. */
  maxSummaryDeleters: 5,
};

/** One configured log destination of a server. */
export interface LogTamperDestination {
  kind: LogKind;
  channelId: string;
}

/** One member of the roster, as the alert needs them. */
export interface LogTamperMember {
  id: string;
  /** Bots and apps are never told about a deletion. */
  bot: boolean;
  /** Whether the member holds Administrator, which grants every channel on its own. */
  administrator: boolean;
  /**
   * The roles the member had when the roster was read. The roster is not kept in the member
   * cache, so this is what a later check has when one of those roles loses Administrator.
   */
  roleIds?: readonly string[];
}

/** One audit log entry, reduced to what the alert matches on. */
export interface LogTamperAuditEntry {
  id: string;
  action: AuditLogEvent;
  executorId: string | null;
  /** When the entry was written, in epoch milliseconds. */
  at: number;
  /** The channel the delete happened in. */
  channelId?: string | undefined;
  /** The author of the deleted message, for a single delete. */
  targetId?: string | null;
  /**
   * How many messages the entry covers: a bulk delete's size or, for a single delete, how many of
   * one author's messages the executor has deleted in the channel so far. Discord raises that
   * count on the same entry, keeping its ID and time, instead of writing a new entry.
   */
  count?: number | undefined;
}

/** The audit entries of a server, and whether they could be read at all. */
export interface LogTamperAuditRead {
  entries: LogTamperAuditEntry[];
  /** False when the bot may not read the audit log, or the read failed. */
  readable: boolean;
}

/**
 * Everything the alert needs from Discord. The default implementation reads the server's settings
 * and calls Discord; a test replaces one part at a time.
 */
export interface LogTamperPorts {
  /** Every configured log destination of the server, with the route it carries. */
  destinations(guildId: string): LogTamperDestination[];
  /** The whole roster of the server, fetched over REST rather than read from the cache. */
  roster(guild: Guild): Promise<LogTamperMember[]>;
  /** The recent audit entries of the server. */
  audit(guild: Guild, type: AuditLogEvent): Promise<LogTamperAuditRead>;
  /** Sends one DM card. It must never ping. */
  sendDm(userId: string, alert: ContainerBuilder): Promise<void>;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** The parts of the alert's Discord access a test replaces. */
    logTamperPorts?: Partial<LogTamperPorts>;
    /** Each server's roster as last fetched for an alert, with when. */
    logTamperRosters?: Map<string, { at: number; members: LogTamperMember[] }>;
    /** Roster fetches in flight, so alerts that overlap share one. */
    logTamperRosterFetches?: Map<string, Promise<LogTamperMember[]>>;
  }
}

function defaultDestinations(guildId: string): LogTamperDestination[] {
  const destinations: LogTamperDestination[] = [];
  for (const kind of logKinds) {
    const channelId = logChannelId(container.db, guildId, kind);
    if (channelId) destinations.push({ kind, channelId });
  }
  return destinations;
}

/** The server's human administrators for an alert, fetched at most once per `rosterTtlMs`. */
export async function cachedRoster(
  guild: Pick<Guild, 'id' | 'members'>,
  now = Date.now(),
): Promise<LogTamperMember[]> {
  container.logTamperRosters ??= new Map();
  const rosters = container.logTamperRosters;
  for (const [id, entry] of rosters) {
    if (now - entry.at >= logTamperLimits.rosterTtlMs) rosters.delete(id);
  }
  const saved = rosters.get(guild.id);
  if (saved) return saved.members;
  container.logTamperRosterFetches ??= new Map();
  const fetches = container.logTamperRosterFetches;
  let fetching = fetches.get(guild.id);
  if (!fetching) {
    // A failure is not kept: the next alert fetches again.
    fetching = fetchAdmins(guild)
      .then((members) => {
        rosters.set(guild.id, { at: now, members });
        return members;
      })
      .finally(() => fetches.delete(guild.id));
    fetches.set(guild.id, fetching);
  }
  return fetching;
}

async function fetchAdmins(guild: Pick<Guild, 'members'>): Promise<LogTamperMember[]> {
  // Only human administrators are ever alerted, so only they are kept, not the whole server.
  const members: LogTamperMember[] = [];
  // Pages over REST, uncached: a gateway fetch of the whole server would keep every member in
  // memory for good. One page at a time, each starting after the highest ID of the last.
  let after: string | undefined;
  for (;;) {
    const page = await guild.members.list({
      limit: logTamperLimits.rosterPageSize,
      cache: false,
      ...(after === undefined ? {} : { after }),
    });
    let size = 0;
    let last = after;
    for (const member of page.values()) {
      size++;
      if (last === undefined || BigInt(member.id) > BigInt(last)) last = member.id;
      if (member.user.bot !== true && member.permissions.has(PermissionFlagsBits.Administrator)) {
        members.push({
          id: member.id,
          bot: false,
          administrator: true,
          roleIds: [...member.roles.cache.keys()],
        });
      }
    }
    if (size < logTamperLimits.rosterPageSize) return members;
    if (last === after) throw new Error('Discord returned a member page without advancing');
    after = last;
  }
}

const defaultRoster = (guild: Guild) => cachedRoster(guild);

/** Maps a discord.js audit entry to the facts the alert matches on. */
export function auditFacts(entry: {
  id: string;
  action: AuditLogEvent;
  executorId: string | null;
  createdTimestamp: number;
  targetId: string | null;
  extra: unknown;
}): LogTamperAuditEntry {
  const extra = entry.extra as { channel?: { id?: string }; count?: number } | null;
  const bulk = entry.action === AuditLogEvent.MessageBulkDelete;
  return {
    id: entry.id,
    action: entry.action,
    executorId: entry.executorId,
    at: entry.createdTimestamp,
    // Discord sends the channel as the target of a bulk delete, and as an option of a single one.
    channelId: bulk ? (entry.targetId ?? undefined) : extra?.channel?.id,
    targetId: bulk ? undefined : entry.targetId,
    count: extra?.count,
  };
}

async function defaultAudit(guild: Guild, type: AuditLogEvent): Promise<LogTamperAuditRead> {
  // Without View Audit Log there is no evidence to read, and the bot must not pretend otherwise.
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
    return { entries: [], readable: false };
  }
  try {
    const { entries } = await guild.fetchAuditLogs({ type, limit: logTamperLimits.auditLimit });
    return { entries: [...entries.values()].map(auditFacts), readable: true };
  } catch {
    return { entries: [], readable: false };
  }
}

async function defaultSendDm(userId: string, alert: ContainerBuilder): Promise<void> {
  await container.client.users.send(userId, {
    components: [alert],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressEmbeds,
    allowedMentions: { parse: [], repliedUser: false },
  });
}

/** The ports in use: the real ones, with the parts a test replaces on top. */
export function tamperPorts(): LogTamperPorts {
  const overrides = container.logTamperPorts;
  return {
    destinations: overrides?.destinations ?? defaultDestinations,
    roster: overrides?.roster ?? defaultRoster,
    audit: overrides?.audit ?? defaultAudit,
    sendDm: overrides?.sendDm ?? defaultSendDm,
  };
}
