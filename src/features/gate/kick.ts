import { container } from '@sapphire/framework';
import {
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import type { CaseOutcome } from '../logs/events.js';
import { logMod } from '../logs/send.js';
import {
  auditReason,
  caseByInteraction,
  logCase,
  type ModerationCase,
} from '../moderation/cases.js';
import type { Mutation } from '../moderation/member-actions.js';
import { lockMember, unlockMember } from '../moderation/member-locks.js';
import { writeCheckedMember } from '../moderation/member-write.js';
import { withModerationDispatch } from '../moderation/rest.js';
import {
  forgetScreening,
  pendingScreening,
  rememberScreening,
} from '../settings/screening-store.js';
import { isTooYoung, oldEnoughAt } from './age.js';
import { gateKickDm } from './cards.js';
import { gateLimits } from './config.js';
import { joinGate } from './store.js';

/** What happened to one young account. */
export type GateKickOutcome =
  | 'kicked'
  | 'unconfirmed'
  | 'failed'
  | 'not-kicked'
  | 'stale'
  | 'retry-check';

interface Burst {
  /** Case cards posted in this window. */
  cards: number;
  dms: number;
  /** Kicks past the card allowance, for the summary. */
  kicked: string[];
  failed: number;
  /** Young accounts left alone: no permission, too high a role, or a staff action running. */
  notKicked: number;
  minAgeDays: number;
  timer: NodeJS.Timeout;
}

interface GateKickState {
  /** Per server, the last kick queued: kicks run one at a time per server. */
  queues: Map<string, Promise<unknown>>;
  joins: Map<string, Promise<GateKickOutcome | undefined>>;
  bursts: Map<string, Burst>;
}

declare module '@sapphire/pieces' {
  interface Container {
    joinGateKicks?: GateKickState;
  }
}

const state = (): GateKickState => {
  container.joinGateKicks ??= { queues: new Map(), joins: new Map(), bursts: new Map() };
  return container.joinGateKicks;
};

/** The interaction ID of a gate kick, one per join, so a repeated join event can't kick twice. */
export const gateKickInteractionId = (userId: string, joinedAt: number) =>
  `gate:${userId}:${joinedAt}`;

/** True while this particular membership is waiting for its age-kick decision. */
export function gateKickPending(member: GuildMember): boolean {
  const { guild, id, joinedTimestamp } = member;
  return (
    joinedTimestamp != null &&
    (container.joinGateKicks?.joins.has(
      `${guild.id}:${gateKickInteractionId(id, joinedTimestamp)}`,
    ) ??
      false)
  );
}

/** A queued role writer can outlive the gate task (or see an update before the leave event). */
export function gateRoleBlocked(member: GuildMember): boolean {
  const { guild, id, joinedTimestamp } = member;
  if (joinedTimestamp == null) return false;
  const active = guild.members.cache.get(id);
  if (active && active.joinedTimestamp !== joinedTimestamp) return true;
  if (gateKickPending(member)) return true;
  if (pendingScreening(guild.id, id, joinedTimestamp)?.gatePending) return true;
  const saved = caseByInteraction(
    container.db,
    guild.id,
    gateKickInteractionId(id, joinedTimestamp),
  );
  return saved?.status === 'applied' || saved?.status === 'pending';
}

function burstFor(guildId: string, minAgeDays: number): Burst {
  const { bursts } = state();
  const existing = bursts.get(guildId);
  if (existing) return existing;
  const burst: Burst = {
    cards: 0,
    dms: 0,
    kicked: [],
    failed: 0,
    notKicked: 0,
    minAgeDays,
    timer: setTimeout(() => {
      bursts.delete(guildId);
      const { kicked, failed, notKicked } = burst;
      if (kicked.length + failed + notKicked === 0) return;
      void logMod(guildId, {
        type: 'gate_kicks',
        kicked: kicked.length,
        userIds: kicked.slice(0, gateLimits.summaryNames),
        failed,
        notKicked,
        minAgeDays: burst.minAgeDays,
      });
    }, gateLimits.windowMs),
  };
  burst.timer.unref?.();
  bursts.set(guildId, burst);
  return burst;
}

const outcomes: Record<ModerationCase['status'], GateKickOutcome> = {
  applied: 'kicked',
  unknown: 'unconfirmed',
  failed: 'failed',
  pending: 'unconfirmed',
};

const caseOutcomes: Partial<Record<ModerationCase['status'], CaseOutcome>> = {
  unknown: { kind: 'unconfirmed' },
  failed: { kind: 'refused', why: 'denied' },
  pending: { kind: 'unsaved', status: 'unknown' },
};

async function currentMember(
  guild: Guild,
  userId: string,
  joinedAt: number,
): Promise<GuildMember | 'stale' | 'unverified'> {
  const cached = guild.members.cache.get(userId);
  if (cached && cached.joinedTimestamp !== joinedAt) return 'stale';
  let member: GuildMember | undefined;
  try {
    member = await guild.members.fetch({ user: userId, force: true, cache: false });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === RESTJSONErrorCodes.UnknownMember) {
      return 'stale';
    }
  }
  const active = guild.members.cache.get(userId);
  if ((active && active.joinedTimestamp !== joinedAt) || (!active && cached)) return 'stale';
  if (member?.joinedTimestamp == null) return 'unverified';
  return member.joinedTimestamp === joinedAt ? member : 'stale';
}

async function kick(
  event: GuildMember,
  joinedAt: number,
  interactionId: string,
): Promise<GateKickOutcome> {
  const { guild, user } = event;
  const stillPending = () => pendingScreening(guild.id, user.id, joinedAt)?.gatePending;
  if (!stillPending()) return 'stale';
  const member = await currentMember(guild, user.id, joinedAt);
  if (member === 'stale' || !stillPending()) return 'stale';
  if (member === 'unverified') return 'retry-check';
  // Staff may change the gate, or the account may come of age, while a join waits in the queue.
  const { minAgeDays, ageAction } = joinGate(container.db, guild.id);
  if (ageAction !== 'kick' || !isTooYoung(user.createdTimestamp, minAgeDays, Date.now())) {
    return 'not-kicked';
  }
  // DMs count against the window the kick started in.
  const burst = burstFor(guild.id, minAgeDays);
  let target = member;
  const bot = guild.members.me;
  // `kickable` covers Kick Members, the owner and both role positions.
  const canKick = bot?.permissions.has(PermissionFlagsBits.KickMembers) && member.kickable;
  if (!bot || !canKick) {
    burst.notKicked++;
    return 'not-kicked';
  }
  // A staff action for this member is running: theirs decides.
  if (!lockMember(guild.id, user.id)) {
    burst.notKicked++;
    return 'not-kicked';
  }
  try {
    const dm = burst.dms < gateLimits.dmsPerWindow;
    if (dm) burst.dms++;
    const request: Mutation = {
      action: 'kick',
      targetId: user.id,
      reason: `Automatic: the account is younger than ${minAgeDays} day${minAgeDays === 1 ? '' : 's'} (join gate).`,
      dm: dm ? { includeReason: true, explicit: false } : undefined,
      unusedIncludeReason: false,
      durationMs: 0,
      deleteHours: 0,
    };
    type Skip = { why: string; outcome: GateKickOutcome };
    let skipped: Skip | undefined;
    const stale: Skip = {
      why: 'This member left or rejoined while the kick was waiting.',
      outcome: 'stale',
    };
    const kickProblem = (member: GuildMember): Skip | undefined => {
      if (!member.kickable || !guild.members.me?.permissions.has(PermissionFlagsBits.KickMembers)) {
        return {
          why: 'I no longer have permission to kick this member.',
          outcome: 'not-kicked',
        };
      }
      const latest = joinGate(container.db, guild.id);
      if (
        latest.ageAction !== 'kick' ||
        !isTooYoung(user.createdTimestamp, latest.minAgeDays, Date.now())
      ) {
        return {
          why: 'The account is no longer subject to the age kick.',
          outcome: 'not-kicked',
        };
      }
      return undefined;
    };
    const detail = {
      kind: 'join-gate' as const,
      minAgeDays,
      accountCreatedAt: user.createdTimestamp,
    };
    const result = await writeCheckedMember(
      {
        db: container.db,
        guild,
        actor: bot,
        botId: bot.id,
        interactionId,
      },
      request,
      {
        bot,
        target,
        write: (entry) => {
          const route = Routes.guildMember(guild.id, user.id);
          const wasCached = guild.members.cache.has(user.id);
          return withModerationDispatch(
            {
              retryRateLimit: false,
              allow: (url, method) => {
                if (method !== 'DELETE' || !url.endsWith(route)) return false;
                const cached = guild.members.cache.get(user.id);
                skipped =
                  !stillPending() || (cached ? cached.joinedTimestamp !== joinedAt : wasCached)
                    ? stale
                    : kickProblem(cached ?? target);
                return skipped === undefined;
              },
            },
            () => target.kick(auditReason(entry)),
          );
        },
      },
      {
        automatic: detail,
        silent: true,
        ...(dm && {
          beforeWrite: async () => {
            const member = await currentMember(guild, user.id, joinedAt);
            if (member === 'stale' || !stillPending()) {
              skipped = stale;
            } else if (member === 'unverified') {
              skipped = {
                why: "I couldn't verify that this was still the same join.",
                outcome: 'unconfirmed',
              };
            } else {
              skipped = kickProblem(member);
              if (!skipped) target = member;
            }
            return skipped?.why;
          },
        }),
        notice: (saved) =>
          gateKickDm(
            guild.name,
            minAgeDays,
            oldEnoughAt(user.createdTimestamp, minAgeDays),
            saved.id,
          ),
      },
    );
    if (result.kind === 'reply') {
      const saved = caseByInteraction(container.db, guild.id, interactionId);
      return saved ? outcomes[saved.status] : 'retry-check';
    }
    const { entry } = result;
    const outcome = outcomes[entry.status];
    // The first few of a window each get a case card; the rest of a raid share one summary. The
    // window may have closed while Discord answered, so record in the current one.
    const current = burstFor(guild.id, minAgeDays);
    if (current.cards < gateLimits.cardsPerWindow) {
      current.cards++;
      const caseOutcome: CaseOutcome | undefined = skipped
        ? { kind: 'skipped', reason: skipped.why }
        : caseOutcomes[entry.status];
      void logCase(entry, {
        automatic: true,
        detail,
        ...(caseOutcome ? { outcome: caseOutcome } : {}),
      });
    } else if (outcome === 'kicked') {
      current.kicked.push(user.id);
    } else {
      current.failed++;
    }
    return skipped?.outcome ?? outcome;
  } finally {
    unlockMember(guild.id, user.id);
  }
}

/**
 * Kicks a human account younger than the gate's minimum age, when the gate kicks on join: DM
 * first (only the first few in a burst), then the kick, as an automatic case reserved before it.
 * Kicks run one at a time per server, so a raid is paced by Discord's rate limits instead of
 * flooding them. Returns undefined when there's no age-kick decision to make. Never throws.
 */
export async function gateJoin(
  member: GuildMember,
  { now = Date.now(), retry = false }: { now?: number; retry?: boolean } = {},
): Promise<GateKickOutcome | undefined> {
  try {
    const { guild, user, joinedTimestamp: joinedAt } = member;
    if (user.bot) return undefined;
    const interactionId = joinedAt == null ? undefined : gateKickInteractionId(user.id, joinedAt);
    if (joinedAt != null && interactionId) {
      if (!retry && pendingScreening(guild.id, user.id, joinedAt)?.gatePending) {
        return 'retry-check';
      }
      const saved = caseByInteraction(container.db, guild.id, interactionId);
      const waiting = container.joinGateKicks?.joins.get(`${guild.id}:${interactionId}`);
      if (waiting) return await waiting;
      if (saved) {
        if (!retry || saved.status === 'failed') return outcomes[saved.status];
        if (saved.status === 'applied') {
          forgetScreening(guild.id, user.id, joinedAt);
          return 'kicked';
        }
        // Startup converts interrupted cases to unknown, without releasing the reservation.
        if (saved.status === 'pending') return 'retry-check';
        // Observe the same join after learning of the uncertain kick, not before it was sent.
        const current = await currentMember(guild, user.id, joinedAt);
        if (current === 'stale') return 'stale';
        return current === 'unverified' ? 'retry-check' : 'not-kicked';
      }
    }
    const { minAgeDays, ageAction } = joinGate(container.db, guild.id);
    if (ageAction !== 'kick' || !isTooYoung(member.user.createdTimestamp, minAgeDays, now)) {
      return undefined;
    }
    if (joinedAt == null || !interactionId) {
      burstFor(guild.id, minAgeDays).notKicked++;
      return 'not-kicked';
    }
    if (!retry) {
      const current = guild.members.cache.get(user.id);
      if (current && current.joinedTimestamp !== joinedAt) return 'stale';
      // Even if the process stops during the DM or kick, recovery can finish this exact join.
      if (!rememberScreening(member, true)) return 'stale';
    }
    const { joins, queues } = state();
    const guildId = guild.id;
    const key = `${guildId}:${interactionId}`;
    const run = (queues.get(guildId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const outcome = await kick(member, joinedAt, interactionId);
        if (outcome === 'kicked' || outcome === 'stale') {
          forgetScreening(guildId, user.id, joinedAt);
        }
        return outcome;
      });
    queues.set(guildId, run);
    joins.set(key, run);
    const cleanup = () => {
      if (queues.get(guildId) === run) queues.delete(guildId);
      if (joins.get(key) === run) joins.delete(key);
    };
    run.then(cleanup, cleanup);
    return await run;
  } catch (error) {
    container.logger.error(`Join gate: could not handle the join of ${member.id}`, error);
    return 'retry-check';
  }
}

/** Clears the queues and pending summaries; for tests. */
export function resetGateKicks(): void {
  const { joins, queues, bursts } = state();
  for (const burst of bursts.values()) clearTimeout(burst.timer);
  queues.clear();
  joins.clear();
  bursts.clear();
}
