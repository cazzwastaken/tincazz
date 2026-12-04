import { container } from '@sapphire/framework';
import {
  type ChatInputCommandInteraction,
  DiscordAPIError,
  escapeMarkdown,
  type Guild,
  type GuildMember,
  MessageFlags,
  RESTJSONErrorCodes,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { addBotText } from '../install/index.js';
import {
  auditReason,
  caseByInteraction,
  finishCase,
  getCase,
  listActiveWarnings,
  listCases,
  logCase,
  type ModerationCase,
  reserveCase,
  revokeWarning,
  unsavedOutcomeDetails,
  warningReversal,
} from './cases.js';
import { classifyDiscordError } from './discord-errors.js';
import {
  authorizeModerator,
  fetchModerationTarget,
  isNativeMemberAction,
  type MemberAction,
  type MemberWriteAction,
  nativeMemberPermissions,
  targetHierarchyProblem,
} from './member-authority.js';
import { memberLimits, parseModerationUserId } from './member-inputs.js';
import { clearOwnBanPurge, markOwnBanPurge } from './own-deletes.js';

type Options = ChatInputCommandInteraction['options'];
type Context = { db: Db; guild: Guild; actor: GuildMember; interactionId: string; botId: string };
type Mutation = {
  targetId: string;
  reason: string;
  notice: string | undefined;
  minutes: number;
  deleteHours: number;
} & (
  | { action: 'revoke-warning'; relatedCaseId: number }
  | { action: Exclude<MemberWriteAction, 'revoke-warning'> }
);
type DiscordWrite = (entry: ModerationCase) => Promise<unknown>;
type Receipt = string | { text: string; recipient: GuildMember; caseId: number; notice: string };

const inFlight = new Set<string>();
const dmTimeoutMs = 3_000;
const unconfirmedDm = " I couldn't confirm delivery of the DM.";
const noCase = 'There is no case with that number in this server.';
const notMember = 'That user is not a member of this server.';
const applied = {
  warn: 'Warning recorded.',
  'revoke-warning': 'Warning revoked. Both cases remain in history.',
  note: 'Staff note recorded.',
  kick: 'Member kicked.',
  ban: 'User banned.',
  unban: 'Ban lifted.',
  timeout: 'Timeout applied.',
  untimeout: 'Timeout removed.',
} satisfies Record<MemberWriteAction, string>;
const notices: Partial<Record<MemberWriteAction, string>> = {
  warn: 'You received a staff warning',
  kick: 'You are being kicked',
  ban: 'You are being banned',
  timeout: 'You were timed out',
};

function selectTarget(
  options: Options,
  action: Exclude<MemberAction, 'case' | 'revoke-warning'>,
): { id: string } | string {
  if (action !== 'ban' && action !== 'unban' && action !== 'history') {
    return { id: options.getUser('user', true).id };
  }
  const user = action === 'unban' ? null : options.getUser('user');
  const input = options.getString('user-id');
  if (user && input !== null) return 'Choose either `user` or `user-id`, not both.';
  if (user) return { id: user.id };
  if (input === null) return 'Choose a user or enter their user ID.';
  const id = parseModerationUserId(input);
  return id ? { id } : 'Enter a valid Discord user ID (use Copy User ID, not a mention).';
}

function prepareMutation(context: Context, options: Options, action: MemberWriteAction) {
  const inputText = options.getString(action === 'note' ? 'text' : 'reason');
  const reason = inputText?.trim();
  if (!reason && (inputText !== null || action === 'warn' || action === 'note')) {
    return action === 'note' ? 'The staff note cannot be blank.' : 'The reason cannot be blank.';
  }
  if (reason && reason.length > memberLimits.textLength) {
    return `Keep the text to ${memberLimits.textLength} characters or fewer.`;
  }

  const minutes = action === 'timeout' ? options.getInteger('minutes', true) : 0;
  if (action === 'timeout' && (minutes < 1 || minutes > memberLimits.timeoutMinutes)) {
    return 'A timeout must be between 1 minute and 28 days.';
  }
  const deleteHours = action === 'ban' ? options.getInteger('delete-hours') : null;
  if (deleteHours !== null && (deleteHours < 1 || deleteHours > memberLimits.deleteHours)) {
    return 'You can request deletion of 1 to 168 hours of messages.';
  }
  const notice = notices[action];
  const fields = {
    reason: reason ?? 'No reason provided.',
    notice: notice && options.getBoolean('notify') === true ? notice : undefined,
    minutes,
    deleteHours: deleteHours ?? 0,
  };
  if (action === 'revoke-warning') {
    const relatedCaseId = options.getInteger('id', true);
    const warning = getCase(context.db, context.guild.id, relatedCaseId);
    if (warning?.action !== 'warn' || warning.status !== 'applied') {
      return 'That case is not a recorded warning in this server.';
    }
    return { ...fields, action, relatedCaseId, targetId: warning.targetId } satisfies Mutation;
  }
  const target = selectTarget(options, action);
  return typeof target === 'string' ? target : { ...fields, action, targetId: target.id };
}

function prepareDiscordWrite(
  guild: Guild,
  request: Mutation,
  member: GuildMember | null,
): DiscordWrite | string | undefined {
  switch (request.action) {
    case 'ban':
      return (entry) => {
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
      };
    case 'unban':
      if (member) return 'That user is already in this server and is not banned.';
      return (entry) => guild.bans.remove(request.targetId, auditReason(entry));
    case 'kick':
      if (!member) return notMember;
      return (entry) => member.kick(auditReason(entry));
    case 'timeout':
    case 'untimeout':
      if (!member) return notMember;
      if (
        request.action === 'untimeout' &&
        (member.communicationDisabledUntilTimestamp ?? 0) <= Date.now()
      ) {
        return 'That member is not timed out. No case was recorded.';
      }
      return (entry) => member.disableCommunicationUntil(entry.expiresAt, auditReason(entry));
    case 'warn':
    case 'note':
      if (!member) return notMember;
      return undefined;
    case 'revoke-warning':
      return undefined;
  }
}

/** A ban of an already-banned user would only add a misleading case. Fail closed if unsure. */
async function existingBanProblem(guild: Guild, userId: string): Promise<string | undefined> {
  try {
    await guild.bans.fetch({ user: userId, force: true });
    return 'That user is already banned. No case was recorded.';
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownBan) {
      return undefined;
    }
    return "I couldn't check whether that user is already banned. No action was taken.";
  }
}

/** Best effort and bounded, so a slow DM can't hold up a removal. Never includes the reason. */
async function sendNotice(member: GuildMember, notice: string, server: string, caseId: number) {
  const name = escapeMarkdown(server.replaceAll('<', '‹'), { maskedLink: true });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, dmTimeoutMs, false);
  });
  const send = Promise.resolve()
    .then(() =>
      member.send({
        content: `${notice} in **${name}**. Tincazz case #${caseId}.`,
        allowedMentions: { parse: [] },
      }),
    )
    .then(
      () => true,
      () => false,
    );
  try {
    return await Promise.race([send, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function previousReceipt(entry: ModerationCase): string {
  const text = `This interaction already has case #${entry.id} (**${entry.status}**).`;
  return entry.status === 'unknown' || entry.status === 'pending'
    ? `${text} Check Discord’s audit log before trying again.`
    : text;
}

async function applyDiscordCase(db: Db, entry: ModerationCase, write: DiscordWrite) {
  let status: 'applied' | 'failed' | 'unknown' = 'applied';
  let refusal = 'Discord rejected the action.';
  try {
    await write(entry);
  } catch (error) {
    if (classifyDiscordError(error) === 'refused' && error instanceof DiscordAPIError) {
      status = 'failed';
      if (error.code === RESTJSONErrorCodes.UnknownBan) {
        refusal = 'Discord says this user is not banned.';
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

  let saved: ModerationCase | undefined;
  try {
    saved = finishCase(db, entry.guildId, entry.id, status);
  } catch {
    // The Discord action cannot be rolled back merely because the local write failed.
    container.logger.error(
      `Could not save moderation outcome for case ${entry.guildId}/${entry.id}`,
    );
  }
  if (!saved) {
    // Without a saved outcome the row stays pending; the mod log keeps the only trace.
    void logCase(entry, unsavedOutcomeDetails(status));
    return `I couldn't save the result of case #${entry.id}. Check Discord’s audit log before trying again.`;
  }
  if (status === 'failed') return `${refusal} Case #${entry.id} (**failed**).`;
  if (status === 'unknown') {
    // The bot's own audit entries are ignored, so this card is the only trace in the mod log.
    void logCase(saved, ['**Outcome:** Unconfirmed. Check Discord’s audit log.']);
    return `Case #${entry.id} (**unknown**): I couldn't confirm the result. Check Discord’s audit log before trying again.`;
  }
  return saved;
}

async function runMemberWrite(context: Context, request: Mutation): Promise<Receipt> {
  const { guild, db, actor, botId, interactionId } = context;
  const { action, targetId, reason } = request;
  if (targetId === actor.id) return "You can't target yourself.";
  if (targetId === guild.ownerId) return "You can't target the server owner.";
  if (targetId === botId) return "You can't target this bot.";

  const [bot, member] = await Promise.all([
    guild.members.fetch({ user: botId, force: true }).catch(() => undefined),
    fetchModerationTarget(guild, targetId),
  ]);
  if (!bot) return "I couldn't check my permissions and role in this server. No action was taken.";
  // Like the channel path: a timed-out bot refuses before reserving a case or sending a DM.
  if ((bot.communicationDisabledUntilTimestamp ?? 0) > Date.now()) {
    return "I'm timed out in this server, so I can't take moderation actions. No action was taken.";
  }
  if (isNativeMemberAction(action)) {
    const [permission, name] = nativeMemberPermissions[action];
    if (!bot.permissions.has(permission)) return `I need **${name}** in this server.`;
  }
  if (member === undefined) return "I couldn't verify whether that user is in this server.";
  if (member) {
    const problem = targetHierarchyProblem(actor, bot, member, action, guild.ownerId);
    if (problem) return problem;
  }
  const write = prepareDiscordWrite(guild, request, member);
  if (typeof write === 'string') return write;
  if (action === 'ban') {
    const problem = await existingBanProblem(guild, targetId);
    if (problem) return problem;
  }

  const createdAt = Date.now();
  const common = { guildId: guild.id, actorId: actor.id, interactionId, reason, createdAt };
  let entry: ModerationCase;
  try {
    if (request.action === 'revoke-warning') {
      const result = revokeWarning(db, { ...common, relatedCaseId: request.relatedCaseId });
      if (result.kind === 'already-revoked') return 'That warning has already been revoked.';
      if (result.kind === 'not-found') return 'That case is not a recorded warning in this server.';
      if (result.kind === 'duplicate') return previousReceipt(result.entry);
      entry = result.entry;
    } else {
      const result = reserveCase(db, {
        ...common,
        action,
        targetId,
        expiresAt: action === 'timeout' ? createdAt + request.minutes * 60_000 : undefined,
        status: write ? undefined : 'applied',
      });
      if (!result.created) return previousReceipt(result.entry);
      entry = result.entry;
    }
  } catch {
    // A database error can include the reason/note as a SQL parameter. Don't log it.
    container.logger.error(
      `Could not record moderation interaction ${interactionId} in ${guild.id}`,
    );
    return "I couldn't record the case. No Discord action was sent.";
  }

  // A bot can't DM someone it no longer shares a server with, so removals notify first.
  let early = '';
  if (request.notice && member && !member.user.bot && (action === 'kick' || action === 'ban')) {
    const sent = await sendNotice(member, request.notice, guild.name, entry.id);
    early = sent ? ' DM sent.' : unconfirmedDm;
  }
  if (write) {
    const result = await applyDiscordCase(db, entry, write);
    if (typeof result === 'string') {
      return early === ' DM sent.'
        ? `${result} The member had already been sent the DM notice.`
        : result;
    }
    entry = result;
  }
  void logCase(
    entry,
    request.deleteHours > 0
      ? [`**Message deletion requested:** last ${request.deleteHours} hour(s)`]
      : undefined,
  );
  const text = `Case #${entry.id}: ${applied[action]}`;
  if (early) return `${text}${early}`;
  if (request.notice) {
    if (!member || member.user.bot) {
      return `${text} No DM was sent: the target was not a current human member.`;
    }
    return { text, recipient: member, caseId: entry.id, notice: request.notice };
  }
  return text;
}

function showCase(db: Db, entry: ModerationCase): string {
  const lines = [
    `**Case #${entry.id} — ${entry.action.replaceAll('-', ' ')}**`,
    `**Status:** ${entry.status}`,
    `**Target:** \`${entry.targetId}\``,
    `**Moderator:** \`${entry.actorId}\``,
    `**Recorded:** <t:${Math.floor(entry.createdAt / 1000)}:f>`,
  ];
  if (entry.expiresAt !== null)
    lines.push(`**Expires:** <t:${Math.floor(entry.expiresAt / 1000)}:f>`);
  if (entry.relatedCaseId !== null) lines.push(`**Related case:** #${entry.relatedCaseId}`);
  if (entry.action === 'warn') {
    const reversal = warningReversal(db, entry.guildId, entry.id);
    if (reversal) lines.push(`**Revoked by:** case #${reversal.id}`);
  }
  const text = escapeMarkdown(entry.reason.replaceAll('<', '‹'), { maskedLink: true });
  lines.push(`**${entry.action === 'note' ? 'Staff note' : 'Reason'}:** ${text}`);
  if (entry.status === 'pending' || entry.status === 'unknown') {
    lines.push('The Discord result is not confirmed. Check its audit log before trying again.');
  }
  return lines.join('\n');
}

function showHistory(
  db: Db,
  guildId: string,
  targetId: string,
  before: number | null,
  activeWarnings: boolean,
) {
  const list = activeWarnings ? listActiveWarnings : listCases;
  const entries = list(db, guildId, targetId, before ?? undefined);
  if (!entries.length) {
    const kind = activeWarnings ? 'active warnings' : 'cases';
    return `No ${before === null ? '' : 'earlier '}${kind} for \`${targetId}\`.`;
  }
  const lines = [
    `**${activeWarnings ? 'Active warnings' : 'Moderation history'} for \`${targetId}\`**`,
    ...entries.map(
      (entry) =>
        `#${entry.id} · ${entry.action.replaceAll('-', ' ')} · ${entry.status} · <t:${Math.floor(entry.createdAt / 1000)}:d>`,
    ),
    'Use `/mod case` to read a specific case.',
  ];
  const oldest = entries.at(-1);
  if (entries.length === 10 && oldest) {
    const filter = activeWarnings ? ' active-warnings:true' : '';
    lines.push(
      `For earlier cases, run \`/mod history user-id:${targetId} before:${oldest.id}${filter}\`.`,
    );
  }
  return lines.join('\n');
}

export async function memberModerationCommand(interaction: ChatInputCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = async (content: string) => {
    try {
      return await interaction.editReply({ content, allowedMentions: { parse: [] } });
    } catch {
      // Sapphire logs command errors. The original Discord error can carry private reply text.
      throw new Error(`Could not send private moderation reply for interaction ${interaction.id}`);
    }
  };
  const { guild, options } = interaction;
  if (!guild) return reply(addBotText);

  const action = options.getSubcommand() as MemberAction;
  const actor = await authorizeModerator(guild, interaction.user.id, action);
  if (typeof actor === 'string') return reply(actor);
  if (action === 'case') {
    const entry = getCase(db, guild.id, options.getInteger('id', true));
    return reply(entry ? showCase(db, entry) : noCase);
  }
  if (action === 'history') {
    const target = selectTarget(options, action);
    if (typeof target === 'string') return reply(target);
    return reply(
      showHistory(
        db,
        guild.id,
        target.id,
        options.getInteger('before'),
        options.getBoolean('active-warnings') === true,
      ),
    );
  }

  const previous = caseByInteraction(db, guild.id, interaction.id);
  if (previous) return reply(previousReceipt(previous));
  const context = {
    db,
    guild,
    actor,
    interactionId: interaction.id,
    botId: interaction.client.user.id,
  };
  const request = prepareMutation(context, options, action);
  if (typeof request === 'string') return reply(request);

  const key = `${guild.id}:${request.targetId}`;
  if (inFlight.has(key)) return reply('Another moderation action for this user is still running.');
  inFlight.add(key);
  let receipt: Receipt;
  try {
    receipt = await runMemberWrite(context, request);
  } finally {
    inFlight.delete(key);
  }
  if (typeof receipt === 'string') return reply(receipt);

  // Notify only after success is durable and outside the mutation guard.
  const { recipient, notice, caseId, text } = receipt;
  const sent = await sendNotice(recipient, notice, guild.name, caseId);
  return reply(`${text}${sent ? ' DM sent.' : unconfirmedDm}`);
}
