import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  type Guild,
  type GuildMember,
  type MessageCreateOptions,
  RESTJSONErrorCodes,
  Routes,
  SnowflakeUtil,
} from 'discord.js';
import type { Db, DbOrTx } from '../../db/index.js';
import { countNukeAction } from '../antinuke/detect.js';
import { isQuarantined, quarantinedStaffText } from '../antinuke/store.js';
import { withAppealButton } from '../appeals/cards.js';
import { closeLiftedAppeals } from '../appeals/lifted.js';
import { appealsChannelId } from '../appeals/store.js';
import { moderationDmDefaults } from '../settings/store.js';
import { previousReceipt, userText } from './case-views.js';
import {
  auditReason,
  finishCase,
  logCase as logCaseCard,
  type ModerationCase,
  reserveCase,
  revokeWarning,
} from './cases.js';
import { classifyDiscordError } from './discord-errors.js';
import { type DiscordWrite, type Mutation, memberActions, notMember } from './member-actions.js';
import {
  fetchModerationTarget,
  isNativeMemberAction,
  moderatorProblem,
  type NativeMemberAction,
  nativeMemberPermissions,
  targetHierarchyProblem,
} from './member-authority.js';
import {
  type DmChoice,
  dmSent,
  noticeMessage,
  sendNotice,
  unconfirmedDm,
  unusedReasonDm,
} from './member-notify.js';
import { ModerationDispatchRefused, withModerationDispatch } from './rest.js';
import {
  confirmTempBanWrite,
  getTempBan,
  removeTempBan,
  setTempBan,
  startTempBanWrite,
  type TempBanKey,
  tempBanAuditSince,
} from './temp-bans.js';

export type WriteContext = {
  db: Db;
  guild: Guild;
  actor: GuildMember;
  interactionId: string;
  botId: string;
};

export type BanState = { banned: false } | { banned: true; reason: string | null } | 'unknown';

/** Whether the user is banned, and the reason Discord holds. Unknown on any other error. */
export async function banState(guild: Guild, userId: string): Promise<BanState> {
  try {
    const ban = await guild.bans.fetch({ user: userId, force: true });
    return { banned: true, reason: ban.reason ?? null };
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownBan) {
      return { banned: false };
    }
    return 'unknown';
  }
}

const time = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;

/** What the reply says about a DM that staff asked for but that was not sent. */
function noDmNote(request: Mutation, dm: DmChoice | undefined, reportBanReason = true): string {
  if (dm?.explicit) return ' No DM was sent: the target was not a current human member.';
  return request.unusedIncludeReason ||
    (!dm && request.action === 'ban' && reportBanReason && request.includeReason !== undefined)
    ? unusedReasonDm
    : '';
}

function resolveBanNotice(db: Db, guildId: string, { notify, includeReason }: Mutation) {
  // Read once for the ban, after asynchronous checks and before sending the pre-ban notice.
  const appeals = appealsChannelId(db, guildId) !== undefined;
  const defaults = moderationDmDefaults(db, guildId);
  const dm: DmChoice | undefined =
    (notify ?? (defaults.notify || appeals))
      ? {
          includeReason: includeReason ?? defaults.includeReason,
          explicit: notify !== undefined || includeReason !== undefined,
        }
      : undefined;
  return { dm, appeals };
}

/**
 * `/ban` for a user who is already banned: only the expiry can change, so the case records the
 * change and no ban is sent. The ban was just confirmed, and sending it again would add an audit
 * entry for nothing (and could delete messages), so a database-only case is enough.
 */
function changeBanExpiry(context: WriteContext, request: Mutation, banReason: string | null) {
  const { db, guild, actor, interactionId } = context;
  const { targetId, durationMs, reason } = request;
  if (request.deleteHours > 0) {
    return 'That user is already banned, so no messages can be deleted. No case was recorded.';
  }
  const previous = getTempBan(db, guild.id, targetId);
  if (durationMs === 0 && !previous) return 'That user is already banned. No case was recorded.';
  const createdAt = Date.now();
  const expiresAt = durationMs > 0 ? createdAt + durationMs : undefined;
  let cutoff: number | undefined;
  if (expiresAt !== undefined && previous?.banReason !== banReason) {
    // The interaction predates the ban lookup. Its Discord timestamp includes any newer
    // audit changes even when the host clock is ahead. confirmedAt marks the verified cutoff.
    if (!/^[1-9]\d{16,19}$/.test(interactionId) || BigInt(interactionId) > 0xffff_ffff_ffff_ffffn) {
      return "I couldn't verify when Discord received this interaction. No expiry was scheduled.";
    }
    cutoff = SnowflakeUtil.timestampFrom(interactionId);
  }
  let result: ReturnType<typeof reserveCase>;
  try {
    result = db.transaction((tx) => {
      const reserved = reserveCase(tx, {
        guildId: guild.id,
        actorId: actor.id,
        interactionId,
        reason,
        createdAt,
        action: 'ban',
        targetId,
        expiresAt,
        relatedCaseId: previous?.caseId,
        status: 'applied',
      });
      // A replayed interaction finds its case and changes nothing again.
      if (!reserved.created) return reserved;
      if (expiresAt === undefined) removeTempBan(tx, guild.id, targetId);
      else {
        const caseId = reserved.entry.id;
        const identity =
          previous?.banReason === banReason
            ? {
                provenance: previous.provenance,
                auditSince: tempBanAuditSince(tx, previous),
                confirmedAt: previous.confirmedAt,
                banAuditAt: previous.banAuditAt,
                externalAuditAt: previous.externalAuditAt,
              }
            : { provenance: 'adopted' as const, auditSince: cutoff, confirmedAt: cutoff };
        setTempBan(tx, {
          guildId: guild.id,
          userId: targetId,
          caseId,
          expiresAt,
          banReason,
          ...identity,
        });
      }
      return reserved;
    });
  } catch {
    // A database error can include the reason as a SQL parameter. Don't log it.
    container.logger.error(
      `Could not record moderation interaction ${interactionId} in ${guild.id}`,
    );
    return "I couldn't record the case. Nothing was changed.";
  }
  if (!result.created) return previousReceipt(result.entry);
  const { entry } = result;
  const who = userText(targetId);
  let text: string;
  if (!previous && expiresAt !== undefined) {
    void logCaseCard(entry, { detail: { kind: 'ban-expiry', change: 'set' } });
    text = `Case #${entry.id}: ${who} was already banned permanently. That ban now ends ${time(expiresAt)}; no new ban was sent.`;
  } else if (previous && expiresAt !== undefined) {
    void logCaseCard(entry, {
      detail: { kind: 'ban-expiry', change: 'replaced', from: previous.expiresAt },
    });
    text = `Case #${entry.id}: The ban on ${who} now ends ${time(expiresAt)} instead of ${time(previous.expiresAt)}; no new ban was sent.`;
  } else {
    const from = previous?.expiresAt ?? createdAt;
    void logCaseCard(entry, { detail: { kind: 'ban-expiry', change: 'removed', from } });
    text = `Case #${entry.id}: The ban on ${who} is now permanent; it no longer ends ${time(from)}. No new ban was sent.`;
  }
  return `${text}${noDmNote(request, request.dm)}`;
}

/** Runs a database write that must not fail the reply: the case is already settled. */
function bestEffort(what: string, write: () => unknown) {
  try {
    write();
  } catch {
    container.logger.error(`Could not ${what}`);
  }
}

type CaseExtras = NonNullable<Parameters<typeof logCaseCard>[1]>;

type DiscordCaseResult = {
  status: 'applied' | 'failed' | 'unknown';
  saved: ModerationCase | undefined;
  text?: string;
  expiryCanceled?: boolean;
  /** Discord refused the write because the user is not banned (Unknown Ban). */
  notBanned?: boolean;
};

async function applyDiscordCase(
  db: Db,
  entry: ModerationCase,
  write: DiscordWrite,
  extras: CaseExtras,
  {
    silent,
    dispatchProblem,
    skipped,
    tempBanKey,
  }: {
    silent?: boolean;
    dispatchProblem?: () => string | undefined;
    skipped?: string;
    tempBanKey?: TempBanKey;
  },
): Promise<DiscordCaseResult> {
  const logCase: typeof logCaseCard = (...args) =>
    silent ? Promise.resolve() : logCaseCard(...args);
  let status: DiscordCaseResult['status'] = 'applied';
  let refusal = 'Discord rejected the action.';
  let notBanned = false;
  if (skipped) {
    status = 'failed';
    refusal = skipped;
  } else {
    try {
      await write(entry);
    } catch (error) {
      if (error instanceof ModerationDispatchRefused) {
        status = 'failed';
        skipped = dispatchProblem?.();
        refusal = skipped ?? 'The action was refused before Discord could apply it.';
      } else if (classifyDiscordError(error) === 'refused' && error instanceof DiscordAPIError) {
        status = 'failed';
        if (error.code === RESTJSONErrorCodes.UnknownBan) {
          refusal = 'Discord says this user is not banned.';
          notBanned = true;
        }
        if (error.code === RESTJSONErrorCodes.UnknownMember) refusal = notMember;
        if (
          error.code === RESTJSONErrorCodes.MissingPermissions ||
          error.code === RESTJSONErrorCodes.MissingAccess
        ) {
          refusal = 'Discord denied the action. Check my permissions and role position.';
        }
      } else {
        status = 'unknown';
      }
    }
  }

  let saved: ModerationCase | undefined;
  let expiryCanceled = false;
  try {
    if (tempBanKey && status === 'applied') {
      const confirmedAt = Date.now();
      const result = db.transaction((tx) => {
        const updated = finishCase(tx, entry.guildId, entry.id, 'applied');
        return {
          saved: updated,
          expiryCanceled: updated !== undefined && confirmTempBanWrite(tx, tempBanKey, confirmedAt),
        };
      });
      saved = result.saved;
      expiryCanceled = result.expiryCanceled;
    } else {
      saved = finishCase(db, entry.guildId, entry.id, status);
    }
  } catch {
    // The Discord action cannot be rolled back merely because the local write failed.
    container.logger.error(
      `Could not save moderation outcome for case ${entry.guildId}/${entry.id}`,
    );
  }
  if (!saved) {
    // Without a saved outcome the row stays pending; the mod log keeps the only trace.
    void logCase(entry, { ...extras, outcome: { kind: 'unsaved', status } });
    return {
      status,
      saved,
      notBanned,
      text: `I couldn't save the result of case #${entry.id}. Check Discord’s audit log before trying again.`,
    };
  }
  if (status === 'failed') {
    // Optional automatic or appeal enforcement must also leave a trace in the mod log.
    if (extras.automatic || extras.detail?.kind === 'appeal') {
      void logCase(saved, {
        ...extras,
        outcome: skipped
          ? { kind: 'skipped', reason: skipped }
          : { kind: 'refused', why: 'denied' },
      });
    }
    return { status, saved, notBanned, text: `${refusal} Case #${entry.id} (**failed**).` };
  }
  if (status === 'unknown') {
    // The bot's own audit entries are ignored, so this card is the only trace in the mod log.
    void logCase(saved, { ...extras, outcome: { kind: 'unconfirmed' } });
    return {
      status,
      saved,
      text: `Case #${entry.id} (**unconfirmed**): I couldn't confirm the result. Check Discord’s audit log before trying again.`,
    };
  }
  return { status, saved, expiryCanceled };
}

/** A DM to send once the case is durable and the per-user guard is released. */
export interface PendingNotice {
  recipient: GuildMember;
  message: MessageCreateOptions;
}

/** What a member write did: only a reply, or a new case with its reply and DM. */
export type WriteResult =
  | { kind: 'reply'; text: string }
  | {
      kind: 'recorded';
      /** The case as last saved; its status says whether Discord applied it. */
      entry: ModerationCase;
      text: string;
      notice?: PendingNotice;
      /** The DM went out before the Discord write (kicks and bans), whatever its delivery. */
      notifiedEarly: boolean;
      /** The target as fetched for this write; null when they are not in the server. */
      target: GuildMember | null;
      bot: GuildMember;
    };

/** Everything the checks found, for the write. */
export interface CheckedWrite {
  bot: GuildMember;
  target: GuildMember | null;
  /** Undefined for a case that only lives in the database. */
  write: DiscordWrite | undefined;
}

/** Options for a case Tincazz takes on its own, on top of a staff action. */
export interface WriteOptions {
  relatedCaseId?: number;
  /** Native staff actions (including escalation) must still be authorized at dispatch. */
  staff?: true;
  /** Logged as automatic, with these facts on the card. */
  automatic?: CaseExtras['detail'];
  /** Replaces the action's own DM. */
  notice?: (saved: ModerationCase, dm: DmChoice) => MessageCreateOptions;
  /** A final precondition after the DM: return a reason to record failure without sending a write. */
  beforeWrite?: () => Promise<string | undefined>;
  /** Posts no case card at all: the caller logs the result (the join gate summarises bursts). */
  silent?: boolean;
  /** Facts for the card of a staff action taken another way than the commands (an accepted appeal). */
  detail?: CaseExtras['detail'];
  /** Link a feature's state in the case reservation transaction, before any Discord write. */
  onReserve?: (tx: DbOrTx, entry: ModerationCase) => void;
}

const reply = (text: string): WriteResult => ({ kind: 'reply', text });

/** Nobody may act on themselves, the owner or this bot, in the server or not. */
export function protectedTargetProblem(
  { actor, guild, botId }: Pick<WriteContext, 'actor' | 'guild' | 'botId'>,
  targetId: string,
) {
  if (targetId === actor.id) return "You can't target yourself.";
  if (targetId === guild.ownerId) return "You can't target the server owner.";
  if (targetId === botId) return "You can't target this bot.";
  return undefined;
}

export function timedOutBot(bot: GuildMember): string | undefined {
  return (bot.communicationDisabledUntilTimestamp ?? 0) > Date.now()
    ? "I'm timed out in this server, so I can't take moderation actions. No action was taken."
    : undefined;
}

export function botProblem(bot: GuildMember, action: Mutation['action']) {
  const timedOut = timedOutBot(bot);
  if (timedOut) return timedOut;
  if (isNativeMemberAction(action)) {
    const [permission, name] = nativeMemberPermissions[action];
    if (!bot.permissions.has(permission)) return `I need **${name}** in this server.`;
  }
  return undefined;
}

function staffWriteProblem(
  context: WriteContext,
  action: NativeMemberAction,
  targetId: string,
  actor: GuildMember | undefined,
  bot: GuildMember | undefined,
  target: GuildMember | null | undefined,
) {
  if (!bot) return "I couldn't check my permissions and role in this server. No action was taken.";
  const problem = moderatorProblem(actor, action) ?? botProblem(bot, action);
  if (problem) return problem;
  const { db, guild } = context;
  if (isQuarantined(db, guild.id, context.actor.id)) return quarantinedStaffText(db, guild.id);
  const protectedTarget = protectedTargetProblem(context, targetId);
  if (protectedTarget) return protectedTarget;
  if (target === undefined) return "I couldn't verify whether that user is in this server.";
  return actor && target
    ? targetHierarchyProblem(actor, bot, target, action, guild.ownerId)
    : undefined;
}

async function refreshStaffWrite(
  context: WriteContext,
  action: NativeMemberAction,
  targetId: string,
) {
  const { guild, actor, botId } = context;
  // Refresh all three memberships and the guild's owner and roles; do permission and hierarchy
  // math only once those reads have all settled.
  const [freshActor, freshBot, target, guildRead] = await Promise.all([
    guild.members.fetch({ user: actor.id, force: true }).catch(() => undefined),
    guild.members.fetch({ user: botId, force: true }).catch(() => undefined),
    fetchModerationTarget(guild, targetId),
    guild.fetch().then(
      () => true,
      () => false,
    ),
  ]);
  const problem = staffWriteProblem(context, action, targetId, freshActor, freshBot, target);
  if (problem) return problem;
  if (!guildRead || target === undefined) {
    return "I couldn't refresh server authority. No action was taken.";
  }
  return target;
}

/** Reauthorizes a staff mutation, then bounds the eventual REST attempt to the latest cache. */
async function prepareStaffDispatch(
  context: WriteContext,
  request: Mutation,
  entry: ModerationCase,
  preserveTimeout: boolean,
) {
  const { action, targetId } = request;
  if (!isNativeMemberAction(action)) return undefined;
  const checked = await refreshStaffWrite(context, action, targetId);
  if (typeof checked === 'string') return checked;
  const { guild, actor, botId } = context;
  const write = memberActions[action].write(guild, request, checked);
  if (typeof write !== 'function') return write;
  const longerTimeout = (target: GuildMember | null) =>
    preserveTimeout &&
    action === 'timeout' &&
    (target?.communicationDisabledUntilTimestamp ?? 0) > (entry.expiresAt ?? 0)
      ? 'That member is already timed out until a later time.'
      : undefined;
  const timeoutProblem = longerTimeout(checked);
  if (timeoutProblem) return timeoutProblem;
  const method =
    action === 'ban' ? 'PUT' : action === 'timeout' || action === 'untimeout' ? 'PATCH' : 'DELETE';
  const route =
    action === 'ban' || action === 'unban'
      ? Routes.guildBan(guild.id, targetId)
      : Routes.guildMember(guild.id, targetId);
  let refusal: string | undefined;
  return {
    write: (saved: ModerationCase) =>
      withModerationDispatch(
        {
          allow: (url, verb) => {
            if (verb !== method || !url.endsWith(route) || !guild.available) return false;
            const { cache } = guild.members;
            const target = cache.get(targetId) ?? null;
            refusal = staffWriteProblem(
              context,
              action,
              targetId,
              cache.get(actor.id),
              cache.get(botId),
              target,
            );
            if (!refusal) {
              refusal =
                Boolean(target) === Boolean(checked)
                  ? longerTimeout(target)
                  : 'The target’s membership changed before the action could be sent.';
            }
            return refusal === undefined;
          },
        },
        () => write(saved),
      ),
    dispatchProblem: () => refusal,
  };
}

/** Checks a staff request against the target, the bot and Discord. A string refuses it. */
export async function checkMemberWrite(
  context: WriteContext,
  request: Mutation,
): Promise<CheckedWrite | { banned: string | null; bot: GuildMember } | string> {
  const { guild, actor, botId } = context;
  const { action, targetId } = request;
  const protectedTarget = protectedTargetProblem(context, targetId);
  if (protectedTarget) return protectedTarget;

  const [bot, member] = await Promise.all([
    guild.members.fetch({ user: botId, force: true }).catch(() => undefined),
    fetchModerationTarget(guild, targetId),
  ]);
  if (!bot) return "I couldn't check my permissions and role in this server. No action was taken.";
  const permissionProblem = botProblem(bot, action);
  if (permissionProblem) return permissionProblem;
  if (member === undefined) return "I couldn't verify whether that user is in this server.";
  if (member) {
    const problem = targetHierarchyProblem(actor, bot, member, action, guild.ownerId);
    if (problem) return problem;
  }
  const write = memberActions[action].write(guild, request, member);
  if (typeof write === 'string') return write;
  if (action === 'ban') {
    const state = await banState(guild, targetId);
    if (state === 'unknown') {
      return "I couldn't check whether that user is already banned. No action was taken.";
    }
    if (state.banned) return { banned: state.reason, bot };
  }
  return { bot, target: member, write };
}

/** Checks, reserves the case, writes to Discord once and reports. Run under the per-user guard. */
export async function runMemberWrite(
  context: WriteContext,
  request: Mutation,
): Promise<WriteResult> {
  const checked = await checkMemberWrite(context, request);
  if (typeof checked === 'string') return reply(checked);
  if ('banned' in checked) {
    const refreshed = await refreshStaffWrite(context, 'ban', request.targetId);
    if (typeof refreshed === 'string') return reply(refreshed);
    return reply(changeBanExpiry(context, request, checked.banned));
  }
  return writeCheckedMember(context, request, checked, { staff: true });
}

/**
 * Reserves the case, sends a kick or ban DM first, writes to Discord once, records the outcome
 * and logs it. The caller has checked the request and holds the per-user guard.
 */
export async function writeCheckedMember(
  context: WriteContext,
  request: Mutation,
  { bot, target: member, write }: CheckedWrite,
  options: WriteOptions = {},
): Promise<WriteResult> {
  const { guild, db, actor, interactionId } = context;
  const { action, targetId, reason } = request;
  const spec = memberActions[action];
  const { dm, appeals } =
    action === 'ban' ? resolveBanNotice(db, guild.id, request) : { dm: request.dm, appeals: false };
  const logCase: typeof logCaseCard = (...args) =>
    options.silent ? Promise.resolve() : logCaseCard(...args);
  const createdAt = Date.now();
  const common = { guildId: guild.id, actorId: actor.id, interactionId, reason, createdAt };
  const timed = action === 'timeout' || (action === 'ban' && request.durationMs > 0);
  const expiresAt = timed ? createdAt + request.durationMs : undefined;
  let entry: ModerationCase;
  try {
    if (request.action === 'revoke-warning') {
      const result = revokeWarning(db, { ...common, relatedCaseId: request.relatedCaseId });
      if (result.kind === 'already-revoked') return reply('That warning has already been revoked.');
      if (result.kind === 'not-found') {
        return reply('That case is not a recorded warning in this server.');
      }
      if (result.kind === 'duplicate') return reply(previousReceipt(result.entry));
      entry = result.entry;
    } else {
      const result = db.transaction((tx) => {
        const reserved = reserveCase(tx, {
          ...common,
          action,
          targetId,
          expiresAt,
          // Lifting a timed ban by hand is linked to the ban it ends.
          relatedCaseId:
            options.relatedCaseId ??
            (action === 'unban' ? getTempBan(tx, guild.id, targetId)?.caseId : undefined),
          status: write ? undefined : 'applied',
        });
        if (reserved.created) options.onReserve?.(tx, reserved.entry);
        // Saved with the case, before the ban: a restart mid-ban still leaves the expiry, which
        // checks that the ban exists before lifting it.
        if (reserved.created && action === 'ban' && expiresAt !== undefined) {
          setTempBan(tx, {
            guildId: guild.id,
            userId: targetId,
            caseId: reserved.entry.id,
            expiresAt,
            banReason: auditReason(reserved.entry),
            provenance: 'written',
          });
        }
        return reserved;
      });
      if (!result.created) return reply(previousReceipt(result.entry));
      entry = result.entry;
    }
  } catch {
    // A database error can include the reason/note as a SQL parameter. Don't log it.
    container.logger.error(
      `Could not record moderation interaction ${interactionId} in ${guild.id}`,
    );
    return reply("I couldn't record the case. No Discord action was sent.");
  }

  const extras: CaseExtras = options.automatic
    ? { automatic: true, detail: options.automatic }
    : options.detail
      ? { detail: options.detail }
      : request.deleteHours > 0
        ? { detail: { kind: 'ban-deletion', hours: request.deleteHours } }
        : {};
  const message = (saved: ModerationCase) => {
    if (!dm || !spec.dm) return undefined;
    const base =
      options.notice?.(saved, dm) ??
      noticeMessage({
        action: spec.dm,
        server: guild.name,
        caseId: saved.id,
        reason: saved.reason,
        includeReason: dm.includeReason,
        until: saved.expiresAt,
      });
    return appeals
      ? withAppealButton(base, {
          guildId: guild.id,
          caseId: saved.id,
          interactionId: saved.interactionId,
        })
      : base;
  };
  let early = '';
  let expiryCanceled: boolean | undefined;
  const recorded = (text: string, notice?: PendingNotice): WriteResult => ({
    kind: 'recorded',
    entry,
    text,
    notice,
    notifiedEarly: early !== '',
    target: member,
    bot,
  });
  const recipient = dm && member && !member.user.bot ? member : undefined;
  if (recipient && spec.notifyFirst) {
    const dmMessage = message(entry);
    if (dmMessage) {
      const sent = await sendNotice(recipient, dmMessage);
      early = sent ? dmSent : unconfirmedDm;
    }
  }
  if (write) {
    let skipped = options.beforeWrite ? await options.beforeWrite() : undefined;
    const staff =
      !skipped && options.staff
        ? await prepareStaffDispatch(
            context,
            request,
            entry,
            options.automatic?.kind === 'escalation',
          )
        : undefined;
    if (typeof staff === 'string') skipped = staff;
    const guarded = typeof staff === 'object' ? staff : undefined;
    const attemptedAt = Date.now();
    const tempBanKey =
      action === 'ban' && expiresAt !== undefined
        ? { guildId: guild.id, userId: targetId, caseId: entry.id }
        : undefined;
    if (tempBanKey && !skipped) {
      try {
        startTempBanWrite(db, tempBanKey, attemptedAt);
      } catch {
        container.logger.error(
          `Could not record the timed ban write for case ${guild.id}/${entry.id}`,
        );
        skipped = "I couldn't record the timed ban write, so no ban was sent.";
      }
    }
    if (action === 'ban' && expiresAt === undefined && !skipped) {
      // Where the fresh read confirmed an old ban is gone, don't leave its expiry on a new ban.
      try {
        removeTempBan(db, guild.id, targetId);
      } catch {
        container.logger.error(`Could not clear an old timed ban for case ${guild.id}/${entry.id}`);
        skipped = "I couldn't clear the old timed ban, so no ban was sent.";
      }
    }
    const result = await applyDiscordCase(db, entry, guarded?.write ?? write, extras, {
      silent: options.silent,
      dispatchProblem: guarded?.dispatchProblem,
      skipped,
      tempBanKey,
    });
    const { saved: settled, status, text } = result;
    expiryCanceled = result.expiryCanceled;
    if (
      status !== 'failed' &&
      (action === 'ban' || action === 'kick') &&
      actor.id !== context.botId
    ) {
      // Discord's audit log names the bot. Count the staff actor (including warning escalations)
      // only if Discord applied the write or might have, even if saving the outcome failed.
      countNukeAction(guild, {
        actorId: actor.id,
        id: `case:${entry.id}`,
        at: attemptedAt,
        action,
      });
    }
    if (tempBanKey && status === 'failed') {
      // A refused ban has nothing to lift. An unconfirmed one keeps its expiry, which checks first.
      bestEffort('forget a refused timed ban', () =>
        removeTempBan(db, guild.id, targetId, entry.id),
      );
    }
    if (action === 'unban' && settled?.status === 'applied') {
      bestEffort('forget a lifted timed ban', () => removeTempBan(db, guild.id, targetId));
      closeLiftedAppeals(db, guild, targetId, settled.id);
    } else if (action === 'unban' && result.notBanned) {
      // Lifted another way (in Discord, say) while this write held off the unban event.
      closeLiftedAppeals(db, guild, targetId);
    }
    entry = settled ?? entry;
    if (text) {
      return recorded(
        early === dmSent ? `${text} The member had already been sent the DM notice.` : text,
      );
    }
  }
  void logCase(entry, extras);
  const who = userText(targetId);
  const text = expiryCanceled
    ? `Case #${entry.id}: Discord accepted the ban on ${who}, but the ban changed during the request. No automatic unban is scheduled.`
    : `Case #${entry.id}: ${spec.applied(who, entry)}`;
  if (early) return recorded(`${text}${early}`);
  const finalMessage = recipient && message(entry);
  if (recipient && finalMessage) return recorded(text, { recipient, message: finalMessage });
  // Only worth saying when staff asked for the DM; by default a departed user simply gets none.
  return recorded(`${text}${noDmNote(request, dm, !options.notice)}`);
}
