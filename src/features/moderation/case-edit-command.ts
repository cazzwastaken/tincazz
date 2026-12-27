import type { Guild, GuildMember } from 'discord.js';
import { PermissionFlagsBits } from 'discord.js';
import { track } from '../../shutdown.js';
import { refreshAppealCard } from '../appeals/card-history.js';
import { getAppeal } from '../appeals/store.js';
import { logMod } from '../logs/index.js';
import { type CaseEditResult, caseEditLimits, recordCaseEdit } from './case-edits.js';
import { isChannelCase, noCase } from './case-views.js';
import { getCase, type ModerationCase } from './cases.js';
import { channelAuthority } from './channel-command.js';
import { canReadDynoSource } from './import-source.js';
import { moderatorProblem } from './member-authority.js';
import type { MemberActionRequest } from './member-command.js';
import { memberLimits } from './member-inputs.js';

const refusals: Record<Exclude<CaseEditResult['kind'], 'edited'>, string> = {
  'not-found': noCase,
  imported: "That case was imported from Dyno, so its reason can't be edited.",
  pending:
    'That case is still in progress. Edit its reason once it has an outcome (a restart settles a stuck one).',
  unchanged: 'The case already has that reason, so nothing changed.',
  full: `That case already has ${caseEditLimits.perCase} edits, the most a case can have. Add a \`/note\` instead.`,
};

/**
 * Why this member may not edit the case (undefined: they may). They must be its moderator or have
 * Manage Server, and still hold the permission its action needs: in the channel for a channel
 * action (and still see it), in the server when that channel is gone.
 */
function caseEditProblem(
  guild: Guild,
  actor: GuildMember,
  entry: ModerationCase,
): string | undefined {
  const { action, actorId, id, targetId } = entry;
  if (isChannelCase(action)) {
    const [permission, name] = channelAuthority[action];
    const channel = guild.channels.cache.get(targetId);
    if (channel) {
      if (!channel.permissionsFor(actor).has(PermissionFlagsBits.ViewChannel | permission)) {
        return `You need **View Channel** and **${name}** in <#${targetId}> to edit this case.`;
      }
    } else if (!actor.permissions.has(permission)) {
      return `You need **${name}** in this server to edit this case.`;
    }
  } else {
    const problem = moderatorProblem(actor, action);
    if (problem) return problem;
    if (targetId === actor.id) return "You can't edit a case about yourself.";
  }
  if (actorId !== actor.id && !actor.permissions.has(PermissionFlagsBits.ManageGuild)) {
    return `Only the moderator of case #${id}, or a member with **Manage Server**, can edit its reason.`;
  }
  return undefined;
}

/**
 * `/edit-case` and `?edit-case`, for an actor `runMemberAction` just authorized. Returns text that
 * never carries a reason or a note, since the prefix answer is public.
 *
 * Nothing awaits between the authority check and the commit, so a restart leaves either no edit or
 * a complete one; only its mod log card or the appeal card's refresh can be missing.
 */
export async function editCase(request: MemberActionRequest, actor: GuildMember): Promise<string> {
  const { db, guild, options } = request;
  const caseId = options.getInteger('case');
  if (caseId === null) return 'Give the number of the case to edit.';
  const reason = options.getString('reason')?.trim();
  if (!reason) return 'The new reason cannot be blank.';
  if (reason.length > memberLimits.textLength) {
    return `Keep the text to ${memberLimits.textLength} characters or fewer.`;
  }
  const entry = getCase(db, guild.id, caseId);
  if (!entry) return noCase;
  if (entry.importChannelId !== null) {
    // Like `/case`: only staff who can read the original channel learn that the case exists.
    const readable = await canReadDynoSource(guild, actor, entry.importChannelId);
    return readable ? refusals.imported : noCase;
  }
  const problem = caseEditProblem(guild, actor, entry);
  if (problem) return problem;

  const now = Date.now();
  let result: CaseEditResult;
  try {
    result = recordCaseEdit(db, {
      guildId: guild.id,
      caseId,
      actorId: actor.id,
      reason,
      createdAt: now,
    });
  } catch {
    // A database error can carry the reason as a SQL parameter, and command errors are logged.
    throw new Error(`Could not save the edit of case #${caseId} in ${guild.id}`);
  }
  if (result.kind !== 'edited') return refusals[result.kind];

  const { edit, previous } = result;
  void track(logMod(guild.id, { type: 'case_edited', entry, edit, previous }, now));
  if (entry.action === 'ban') {
    // An appeal card shows the ban's reason: bring it up to date.
    const appeal = getAppeal(db, guild.id, caseId);
    if (appeal) void track(refreshAppealCard(db, guild, appeal));
  }
  return `Edited the ${entry.action === 'note' ? 'text' : 'reason'} of case #${caseId}. \`/case\` still shows the original, and nobody was DMed. Discord's audit log and ban list don't change.`;
}
