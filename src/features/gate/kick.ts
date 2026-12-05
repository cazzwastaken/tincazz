import { container } from '@sapphire/framework';
import { type GuildMember, PermissionFlagsBits } from 'discord.js';
import type { CaseOutcome } from '../logs/events.js';
import { logMod } from '../logs/send.js';
import { logCase, type ModerationCase } from '../moderation/cases.js';
import type { Mutation } from '../moderation/member-actions.js';
import { memberActions } from '../moderation/member-actions.js';
import { lockMember, unlockMember } from '../moderation/member-locks.js';
import { writeCheckedMember } from '../moderation/member-write.js';
import { isTooYoung, oldEnoughAt } from './age.js';
import { gateKickDm } from './cards.js';
import { gateLimits } from './config.js';
import { joinGate } from './store.js';

/** What happened to one young account. */
export type GateKickOutcome = 'kicked' | 'unconfirmed' | 'failed' | 'not-kicked';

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
  bursts: Map<string, Burst>;
}

declare module '@sapphire/pieces' {
  interface Container {
    joinGateKicks?: GateKickState;
  }
}

const state = (): GateKickState => {
  container.joinGateKicks ??= { queues: new Map(), bursts: new Map() };
  return container.joinGateKicks;
};

/** The interaction ID of a gate kick, one per join, so a repeated join event can't kick twice. */
export const gateKickInteractionId = (userId: string, joinedAt: number) =>
  `gate:${userId}:${joinedAt}`;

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

async function kick(member: GuildMember): Promise<GateKickOutcome | undefined> {
  const { guild, user } = member;
  // Read the gate and the clock again: staff may have changed the gate, and the account may have
  // come of age, while this join waited in the queue.
  const { minAgeDays, ageAction } = joinGate(container.db, guild.id);
  if (ageAction !== 'kick' || !isTooYoung(user.createdTimestamp, minAgeDays, Date.now())) {
    return undefined;
  }
  // DMs count against the window the kick started in.
  const burst = burstFor(guild.id, minAgeDays);
  // The case ID is built from the join time; without it a repeated event could kick twice.
  const joinedAt = member.joinedTimestamp;
  if (joinedAt === null) {
    burst.notKicked++;
    return 'not-kicked';
  }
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
    const write = memberActions.kick.write(guild, request, member);
    if (typeof write !== 'function') {
      burst.notKicked++;
      return 'not-kicked';
    }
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
        interactionId: gateKickInteractionId(user.id, joinedAt),
      },
      request,
      { bot, target: member, write },
      {
        automatic: detail,
        silent: true,
        notice: (saved) =>
          gateKickDm(
            guild.name,
            minAgeDays,
            oldEnoughAt(user.createdTimestamp, minAgeDays),
            saved.id,
          ),
      },
    );
    // A repeated join event: the first one's case already holds the result.
    if (result.kind === 'reply') return 'not-kicked';
    const { entry } = result;
    const outcome = outcomes[entry.status];
    // The first few of a window each get a case card; the rest of a raid share one summary. The
    // window may have closed while Discord answered, so record in the current one.
    const current = burstFor(guild.id, minAgeDays);
    if (current.cards < gateLimits.cardsPerWindow) {
      current.cards++;
      const caseOutcome = caseOutcomes[entry.status];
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
    return outcome;
  } finally {
    unlockMember(guild.id, user.id);
  }
}

/**
 * Kicks a human account younger than the gate's minimum age, when the gate kicks on join: DM
 * first (only the first few in a burst), then the kick, as an automatic case reserved before it.
 * Kicks run one at a time per server, so a raid is paced by Discord's rate limits instead of
 * flooding them. Returns undefined when the gate does not apply. Never throws.
 */
export async function gateJoin(
  member: GuildMember,
  now = Date.now(),
): Promise<GateKickOutcome | undefined> {
  try {
    if (member.user.bot) return undefined;
    const { minAgeDays, ageAction } = joinGate(container.db, member.guild.id);
    if (ageAction !== 'kick' || !isTooYoung(member.user.createdTimestamp, minAgeDays, now)) {
      return undefined;
    }
    const { queues } = state();
    const guildId = member.guild.id;
    const run = (queues.get(guildId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => kick(member));
    queues.set(guildId, run);
    const cleanup = () => {
      if (queues.get(guildId) === run) queues.delete(guildId);
    };
    run.then(cleanup, cleanup);
    return await run;
  } catch (error) {
    container.logger.error(`Join gate: could not handle the join of ${member.id}`, error);
    return undefined;
  }
}

/** Clears the queues and pending summaries; for tests. */
export function resetGateKicks(): void {
  const { queues, bursts } = state();
  for (const burst of bursts.values()) clearTimeout(burst.timer);
  queues.clear();
  bursts.clear();
}
