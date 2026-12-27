import { container } from '@sapphire/framework';
import { type Guild, Routes } from 'discord.js';
import type { Db } from '../../db/index.js';
import { countNukeAction } from '../antinuke/detect.js';
import { mentionList, plural } from '../logs/card-kit.js';
import { logMod } from '../logs/index.js';
import {
  auditReason,
  finishCase,
  type ModerationCase,
  massBanInteractionId,
  reserveCase,
} from '../moderation/cases.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { lockMember, unlockMember } from '../moderation/member-locks.js';
import { clearOwnBanPurge, markOwnBanPurge } from '../moderation/own-deletes.js';
import { withModerationDispatch } from '../moderation/rest.js';
import { removeTempBan } from '../moderation/temp-bans.js';
import type { ConfirmOutcome } from '../ui/confirm.js';
import { raidBotProblem, raidStaffProblem } from './authority.js';
import {
  checkMassBan,
  type LeftOut,
  leaveOut,
  leftOutLines,
  massBanAllowanceProblem,
  massBanTargetProblem,
} from './check.js';
import { raidLimits } from './config.js';

export interface MassBanRequest {
  /** The command's interaction ID: every case of the list is keyed on it. */
  token: string;
  /** The users the prompt said would be banned. Confirm can only drop some, never add. */
  ids: string[];
  reason: string;
  deleteHours: number;
}

type Status = 'applied' | 'failed' | 'unknown';

const outcome = (ok: boolean, lines: readonly string[]): ConfirmOutcome => ({
  ok,
  text: lines.join('\n'),
});

/** Saves one pending case per user, before Discord is asked. A repeated press finds its cases. */
function reserveMassBan(
  db: Db,
  guildId: string,
  actorId: string,
  { token, reason }: MassBanRequest,
  ids: readonly string[],
  leftOut: LeftOut,
): ModerationCase[] {
  const createdAt = Date.now();
  return db.transaction((tx) => {
    const entries: ModerationCase[] = [];
    for (const targetId of ids) {
      const { created, entry } = reserveCase(tx, {
        guildId,
        actorId,
        interactionId: massBanInteractionId(token, targetId),
        action: 'ban',
        targetId,
        reason,
        createdAt,
      });
      if (!created) {
        leaveOut(leftOut, 'This request already has a case for them.', targetId);
        continue;
      }
      // They are not banned now, so an old timed ban's end must not lift this one.
      removeTempBan(tx, guildId, targetId);
      entries.push(entry);
    }
    return entries;
  });
}

/** Sends the one bulk ban and says what became of each user. Never throws, never repeats it. */
async function sendMassBan(
  db: Db,
  guild: Guild,
  actorId: string,
  botId: string,
  entries: readonly ModerationCase[],
  deleteHours: number,
): Promise<{ statusOf: (id: string) => Status; note?: string }> {
  const route = Routes.guildBulkBan(guild.id);
  const first = entries[0] as ModerationCase;
  const ids = entries.map(({ targetId }) => targetId);
  let refusal: string | undefined;
  // The request can wait in Discord's queue, so the last look is at the actual attempt.
  const problemNow = () => {
    const { cache } = guild.members;
    const actor = cache.get(actorId);
    const bot = cache.get(botId);
    const problem =
      raidStaffProblem(db, guild.id, actorId, actor, 'ban') ??
      raidBotProblem(bot, 'ban') ??
      massBanAllowanceProblem(guild, actorId, ids.length);
    if (problem || !actor || !bot) return problem;
    for (const id of ids) {
      const target = massBanTargetProblem(guild, actor, bot, id, cache.get(id));
      if (target) return `<@${id}>: ${target}`;
    }
    return undefined;
  };
  try {
    const result = await withModerationDispatch(
      {
        allow: (url, method) => {
          if (method !== 'POST' || !url.endsWith(route)) return false;
          refusal = guild.available ? problemNow() : 'Discord says this server is unavailable.';
          return refusal === undefined;
        },
      },
      () =>
        guild.members.bulkBan(ids, {
          reason: auditReason(first, entries.at(-1)?.id),
          deleteMessageSeconds: deleteHours * 3600,
        }),
    );
    const banned = new Set(result.bannedUsers);
    const failed = new Set(result.failedUsers);
    return {
      statusOf: (id) => (banned.has(id) ? 'applied' : failed.has(id) ? 'failed' : 'unknown'),
    };
  } catch (error) {
    if (refusal) return { statusOf: () => 'failed', note: `Nothing was sent. ${refusal}` };
    const status = classifyDiscordError(error) === 'refused' ? 'failed' : 'unknown';
    return { statusOf: () => status };
  }
}

/** Saves every outcome at once. False leaves the cases pending for the startup recovery. */
function settleMassBan(
  db: Db,
  entries: readonly ModerationCase[],
  statusOf: (id: string) => Status,
) {
  try {
    db.transaction((tx) => {
      for (const { guildId, id, targetId } of entries) {
        finishCase(tx, guildId, id, statusOf(targetId));
      }
    });
    return true;
  } catch {
    const { guildId, id } = entries[0] as ModerationCase;
    container.logger.error(`Could not save the outcome of the mass ban from case ${guildId}/${id}`);
    return false;
  }
}

async function banLocked(
  db: Db,
  guild: Guild,
  actorId: string,
  botId: string,
  request: MassBanRequest,
  locked: readonly string[],
  leftOut: LeftOut,
): Promise<ConfirmOutcome> {
  const checked = await checkMassBan(db, guild, actorId, botId, locked, leftOut);
  if (typeof checked === 'string') return outcome(false, [checked]);
  let entries: ModerationCase[];
  try {
    entries = reserveMassBan(db, guild.id, actorId, request, checked.ready, leftOut);
  } catch {
    // A database error can include the reason as a SQL parameter. Don't log it.
    container.logger.error(`Could not record mass ban ${request.token} in ${guild.id}`);
    return outcome(false, ["I couldn't record the cases. Nobody was banned."]);
  }
  const first = entries[0];
  if (!first) return outcome(false, ['Nobody was banned.', ...leftOutLines(leftOut)]);

  const { deleteHours, reason } = request;
  if (deleteHours > 0) for (const { targetId } of entries) markOwnBanPurge(guild.id, targetId);
  const attemptedAt = Date.now();
  const { statusOf, note } = await sendMassBan(db, guild, actorId, botId, entries, deleteHours);
  const users: Record<Status, string[]> = { applied: [], failed: [], unknown: [] };
  for (const { id, targetId } of entries) {
    const status = statusOf(targetId);
    users[status].push(targetId);
    if (status === 'failed') {
      if (deleteHours > 0) clearOwnBanPurge(guild.id, targetId);
    } else {
      // Counted like a `/ban`, whether or not the outcome can be saved.
      countNukeAction(guild, { actorId, id: `case:${id}`, at: attemptedAt, action: 'ban' });
    }
  }
  const saved = settleMassBan(db, entries, statusOf);
  const lastCaseId = entries.at(-1)?.id ?? first.id;
  void logMod(guild.id, {
    type: 'mass_ban',
    actorId,
    firstCaseId: first.id,
    lastCaseId,
    reason,
    deleteHours,
    banned: users.applied,
    failed: users.failed,
    unknown: users.unknown,
    saved,
  });

  const named = (ids: readonly string[]) => mentionList(ids, raidLimits.usersShown);
  return outcome(users.applied.length > 0, [
    `**Banned ${users.applied.length} of ${plural(entries.length, 'user')}.** ${entries.length === 1 ? `Case #${first.id}` : `Cases #${first.id} to #${lastCaseId}`}.`,
    ...(note ? [note] : []),
    ...(users.failed.length > 0 && !note
      ? [`**Refused by Discord (${users.failed.length}):** ${named(users.failed)}`]
      : []),
    ...(users.unknown.length > 0
      ? [
          `**Unconfirmed (${users.unknown.length}):** ${named(users.unknown)}\nDiscord didn't confirm these, and I won't send them again. Check the ban list, then run \`/raid ban\` with the same list: whoever is banned already is left out.`,
        ]
      : []),
    ...(leftOut.size > 0 ? ['**Skipped since the prompt:**', ...leftOutLines(leftOut)] : []),
    ...(saved
      ? []
      : ["I couldn't save the result, so the cases read **in progress** until I restart."]),
  ]);
}

/**
 * The confirmed mass ban. What each crash point leaves: before the cases are saved, nothing;
 * after that, pending cases that the startup recovery marks unconfirmed. It is never sent again.
 */
export async function runMassBan(
  db: Db,
  guild: Guild,
  actorId: string,
  botId: string,
  request: MassBanRequest,
): Promise<ConfirmOutcome> {
  const leftOut: LeftOut = new Map();
  // Taken without waiting, so two runs (or a run and a `/ban`) can never wait for each other.
  const locked = request.ids.filter((id) => {
    if (lockMember(guild.id, id)) return true;
    leaveOut(leftOut, 'Another moderation action for them is still running.', id);
    return false;
  });
  try {
    return await banLocked(db, guild, actorId, botId, request, locked, leftOut);
  } finally {
    for (const id of locked) unlockMember(guild.id, id);
  }
}
