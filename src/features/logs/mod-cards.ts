import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  FileBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from 'discord.js';
import { antinukeLimits } from '../antinuke/config.js';
import { nukeReportLines, nukeReportTitle } from '../antinuke/report.js';
import { durationText } from '../duration/index.js';
import type { ModerationCase } from '../moderation/cases.js';
import { escalationActionText, escalationSkipText } from '../moderation/escalation-rules.js';
import type { MessageLogFile } from '../moderation/message-attachments.js';
import { staffText } from '../moderation/staff-text.js';
import { raidLimits } from '../raid/config.js';
import { accents, card, discordTime } from '../ui/index.js';
import { build, mention, mentionList, plural, short, time, who } from './card-kit.js';
import { encodeMessageUserId } from './custom-ids.js';
import type {
  AiChatDetail,
  AiChatFailure,
  AuditAction,
  AutoModActionFacts,
  CaseDetail,
  CaseOutcome,
  ModEvent,
} from './events.js';
import { giveawayModCard } from './giveaway-cards.js';

function aiChatFailureText(reason: AiChatFailure): string {
  switch (reason.kind) {
    case 'http':
      return `the AI provider answered HTTP ${reason.status}`;
    case 'network':
      return 'the AI provider could not be reached';
    case 'timeout':
      return 'the AI provider timed out';
    case 'empty':
      return 'the model returned no text';
    case 'invalid':
      return 'the AI provider sent a response the bot could not read';
    case 'reply_failed':
      return 'the reply could not be posted (check the bot can send messages and read history there)';
    case 'out_of_budget':
      return 'the daily AI budget is spent';
  }
}

/** The diagnostic line of a failed AI answer, as `key value` pairs. */
function aiChatDetailText(detail: AiChatDetail): string {
  const pairs: Array<[string, string | number | undefined]> = [
    ['attempts', detail.attempts],
    ['in flight', detail.inflight],
    ['model', detail.model],
    ['searched', detail.searched ? 'yes' : 'no'],
    ['took', detail.elapsedMs === undefined ? undefined : `${detail.elapsedMs} ms`],
    ['finish', detail.finishReason],
    ['code', detail.code],
    ['retry-after', detail.retryAfter],
    ['prompt tokens', detail.promptTokens],
    ['completion tokens', detail.completionTokens],
    ['returned chars', detail.contentChars],
    ['request id', detail.requestId],
  ];
  return pairs
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key} \`${value}\``)
    .join(' · ');
}

type CaseAction = ModerationCase['action'];

const caseLabels: Record<CaseAction, string> = {
  warn: 'Warning',
  'revoke-warning': 'Warning revoked',
  note: 'Staff note',
  kick: 'Kick',
  ban: 'Ban',
  unban: 'Unban',
  timeout: 'Timeout',
  untimeout: 'Timeout removed',
  purge: 'Purge',
  slowmode: 'Slowmode',
  lock: 'Lock',
  unlock: 'Unlock',
};

/** Red removes someone, gold restricts, green undoes, blue only records. */
const caseAccents: Record<CaseAction, number> = {
  ban: accents.error,
  kick: accents.error,
  timeout: accents.gold,
  warn: accents.gold,
  purge: accents.gold,
  lock: accents.gold,
  slowmode: accents.gold,
  unban: accents.win,
  untimeout: accents.win,
  'revoke-warning': accents.win,
  unlock: accents.win,
  note: accents.brand,
};

const channelActions: ReadonlySet<CaseAction> = new Set(['purge', 'slowmode', 'lock', 'unlock']);
const noReason = 'No reason provided.';

function caseDetailLines(detail: CaseDetail): string[] {
  switch (detail.kind) {
    case 'ban-deletion':
      return [`**Messages deleted:** the last ${plural(detail.hours, 'hour')}`];
    case 'ban-expiry':
      switch (detail.change) {
        case 'set':
          return ['**Changed:** the ban was permanent and now ends. No new ban was sent.'];
        case 'replaced':
          return [`**Changed:** the ban was to end ${time(detail.from)}. No new ban was sent.`];
        case 'removed':
          return [
            `**Changed:** the ban no longer ends ${time(detail.from)}; it is permanent. No new ban was sent.`,
          ];
      }
      break;
    case 'purge': {
      const lines = [
        `**Checked:** ${plural(detail.checked, 'message')}`,
        `**${detail.counted === 'submitted' ? 'Submitted for deletion' : 'Deleted'}:** ${plural(detail.count, 'message')}`,
      ];
      if (detail.authorId) lines.push(`**From:** ${who(detail.authorId)}`);
      return lines;
    }
    case 'slowmode':
      return [`**Slowmode:** ${durationText(detail.seconds * 1000)}`];
    case 'lock': {
      const lines: string[] = [];
      const bypass = [
        detail.bypassRoles > 0 ? plural(detail.bypassRoles, 'role') : '',
        detail.bypassMembers > 0 ? plural(detail.bypassMembers, 'member') : '',
      ].filter(Boolean);
      if (bypass.length > 0) {
        lines.push(
          `**Can still post:** ${bypass.join(' and ')}, allowed by this channel’s own permissions`,
        );
      }
      if (detail.inCategory) lines.push('-# The channel may no longer sync with its category.');
      return lines;
    }
    case 'unlock':
      return [
        ...(detail.alreadyRestored ? ['**Note:** the permissions were already restored'] : []),
        ...(detail.inCategory ? ['-# Check that it syncs with its category again.'] : []),
      ];
    case 'escalation':
      return [
        detail.warnings === undefined
          ? '**Escalation:** triggered by a warning escalation rule'
          : `**Escalation:** ${plural(detail.warnings, 'active warning')} reached a warning escalation rule`,
      ];
    case 'join-gate':
      return [
        `**Join gate:** the account was created ${time(detail.accountCreatedAt)}, less than ${plural(detail.minAgeDays, 'day')} ago`,
      ];
    case 'appeal':
      return [`**Appeal:** accepted their appeal of ban case #${detail.banCaseId}`];
  }
}

const unsavedLabels = {
  applied: 'Discord applied it',
  failed: 'Discord refused it',
  unknown: 'Discord did not confirm it',
} as const;

function caseOutcomeLines(outcome: CaseOutcome, event: CaseEvent): string[] {
  const { entry } = event;
  // An automatic action is never retried, so staff take over: the end of a timed ban, or a
  // warning escalation.
  const escalation = event.detail?.kind === 'escalation';
  const gate = event.detail?.kind === 'join-gate';
  const label = caseLabels[entry.action].toLowerCase();
  const lift = `\`/unban user-id:${entry.targetId}\``;
  if (gate && (outcome.kind === 'unconfirmed' || outcome.kind === 'refused')) {
    return [
      outcome.kind === 'unconfirmed'
        ? "⚠️ **Unconfirmed:** Discord did not confirm this automatic kick, and it won't be retried. Check Discord's audit log."
        : "⚠️ **Refused:** Discord refused this automatic kick, and it won't be retried. Check that I have Kick Members and that my role is above theirs.",
    ];
  }
  switch (outcome.kind) {
    case 'unconfirmed':
      if (event.automatic && escalation) {
        return [
          `⚠️ **Unconfirmed:** Discord did not confirm this automatic ${label}, and it won't be retried. Check Discord's audit log; the warning stands either way.`,
        ];
      }
      if (event.automatic) {
        return [
          `⚠️ **Unconfirmed:** Discord did not confirm this automatic unban, and it won't be retried. Check the server's ban list: if they are still banned, lift it with ${lift}.`,
        ];
      }
      return ["⚠️ **Unconfirmed:** check Discord's audit log before trying again."];
    case 'refused':
      if (escalation) {
        return [
          `⚠️ **Refused:** Discord refused this automatic ${label}, and it won't be retried. The warning stands. Check my permissions and role position, then apply it by hand if it should still happen.`,
        ];
      }
      if (outcome.why === 'not-banned') {
        return ['**Result:** they were no longer banned, so there was nothing to lift.'];
      }
      return [
        `⚠️ **Refused:** Discord refused this automatic unban, and it won't be retried. Check that I have Ban Members, then lift it with ${lift} if the ban should end.`,
      ];
    case 'skipped':
      return [`**Not attempted:** ${outcome.reason}`];
    case 'restarted':
      return [
        "⚠️ **Unconfirmed:** cut off by a restart or a failed save. Check Discord's audit log.",
      ];
    case 'unsaved':
      return [
        `⚠️ **Not saved:** ${unsavedLabels[outcome.status]}, but the case may still show as pending.`,
      ];
  }
}

type CaseEvent = Extract<ModEvent, { type: 'case' }>;

function caseCard(event: CaseEvent, now: number): ContainerBuilder {
  const { entry } = event;
  const lines = [
    channelActions.has(entry.action)
      ? `**Channel:** <#${entry.targetId}>`
      : `**Member:** ${who(entry.targetId)}`,
    event.automatic
      ? event.detail?.kind === 'escalation'
        ? `**Moderator:** automatic, after a warning by ${who(entry.actorId)}`
        : '**Moderator:** automatic'
      : `**Moderator:** ${who(entry.actorId)}`,
  ];
  if (entry.action === 'note') {
    // Note text stays in the case: staff open it with /case.
    lines.push(`**Note:** private, open it with \`/case id:${entry.id}\``);
  } else if (entry.reason !== noReason) {
    lines.push(`**Reason:** ${staffText(entry.reason)}`);
  }
  if (entry.expiresAt !== null) lines.push(`**Until:** ${time(entry.expiresAt)}`);
  if (entry.relatedCaseId !== null) {
    lines.push(
      entry.action === 'revoke-warning'
        ? `**Revokes:** case #${entry.relatedCaseId}`
        : `**Related case:** #${entry.relatedCaseId}`,
    );
  }
  if (event.detail) lines.push(...caseDetailLines(event.detail));
  if (event.outcome) lines.push(...caseOutcomeLines(event.outcome, event));
  return build(
    caseAccents[entry.action],
    `Case #${entry.id} · ${caseLabels[entry.action]}`,
    lines,
    now,
  );
}

function caseEditedCard(
  { entry, edit, previous }: Extract<ModEvent, { type: 'case_edited' }>,
  now: number,
): ContainerBuilder {
  const note = entry.action === 'note';
  return build(
    accents.brand,
    `Case #${entry.id} · ${note ? 'Note' : 'Reason'} edited`,
    [
      channelActions.has(entry.action)
        ? `**Channel:** <#${entry.targetId}>`
        : `**Member:** ${who(entry.targetId)}`,
      `**Edited by:** ${who(edit.actorId)}`,
      ...(entry.actorId === edit.actorId ? [] : [`**Moderator:** ${who(entry.actorId)}`]),
      ...(note
        ? [`**Note:** private, open it with \`/case id:${entry.id}\``]
        : [
            `**Before:** ${previous === noReason ? '*(no reason)*' : staffText(previous)}`,
            `**After:** ${staffText(edit.reason)}`,
          ]),
      "-# Discord's audit log and ban list keep the original. The member was not told.",
    ],
    now,
  );
}

/** A span in its largest whole unit, rounded down: `3 days`, `5 hours`. */
function spanText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? plural(hours, 'hour') : plural(Math.floor(hours / 24), 'day');
}

function memberBurstCard(
  event: Extract<ModEvent, { type: 'member_burst' }>,
  now: number,
): ContainerBuilder {
  const named = (ids: string[], total: number) =>
    `${plural(total, 'account')}: ${ids.map(mention).join(' ')}${total > ids.length ? ` and ${(total - ids.length).toLocaleString('en-US')} more` : ''}`;
  const { joined, joinedCount, left, leftCount, bots, newAccounts, withCases } = event;
  return build(
    newAccounts > 0 ? accents.gold : accents.brand,
    'Many joins and leaves',
    [
      'The first ones in this minute have their own cards; this covers the rest.',
      ...(joinedCount > 0 ? [`**Joined:** ${named(joined, joinedCount)}`] : []),
      ...(newAccounts > 0 ? [`**New accounts:** ${newAccounts} younger than a week`] : []),
      ...(withCases > 0 ? [`**With earlier cases:** ${withCases}. See \`/history\`.`] : []),
      ...(leftCount > 0 ? [`**Left:** ${named(left, leftCount)}`] : []),
      ...(bots > 0 ? [`**Bots:** ${bots} of these`] : []),
    ],
    now,
  );
}

const auditTitles: Record<AuditAction, string> = {
  kick: 'Member kicked',
  ban: 'Member banned',
  unban: 'Member unbanned',
  timeout: 'Member timed out',
  'timeout-changed': 'Timeout changed',
  untimeout: 'Timeout removed',
};

const auditAccents: Record<AuditAction, number> = {
  kick: accents.error,
  ban: accents.error,
  timeout: accents.gold,
  'timeout-changed': accents.gold,
  unban: accents.win,
  untimeout: accents.win,
};

function autoModAction(action: AutoModActionFacts): string {
  switch (action.kind) {
    case 'block-message':
      return 'blocked the message';
    case 'alert':
      return 'sent an alert';
    case 'timeout':
      return action.seconds
        ? `timed them out for ${durationText(action.seconds * 1000)}`
        : 'timed them out';
    case 'block-interaction':
      return 'blocked their interaction';
  }
}

function sentence(parts: string[]): string {
  const text =
    parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

const roleTargetLabels = { humans: 'members', bots: 'bots', both: 'members and bots' } as const;

type RoleRunEvent = Extract<ModEvent, { type: 'role_run_finished' }>;

function roleRunLine(event: RoleRunEvent): string {
  const adding = event.action === 'add';
  const by = event.actorId ? ` (by ${mention(event.actorId)})` : '';
  return `${adding ? 'Adding' : 'Removing'} <@&${event.roleId}> ${adding ? 'to' : 'from'} ${roleTargetLabels[event.target]}${by}`;
}

function restoreRoleMentions(ids: string[]): string {
  const shown = ids
    .slice(0, antinukeLimits.rolesShown)
    .map((id) => `<@&${id}>`)
    .join(', ');
  const extra = ids.length - antinukeLimits.rolesShown;
  return extra > 0 ? `${shown} and ${extra} more` : shown;
}

interface MessageCardInput {
  accent: number;
  title: string;
  authorId?: string;
  deleterId?: string;
  guildId: string;
  channelId: string;
  messageId: string;
  body?: string;
  jumpLabel: string;
}

/** Keep the body well inside a text display (Discord allows 4,000 characters per display). */
function clipMessageBody(text: string): string {
  if (text.length <= 2000) return text;
  const cutoff = 1999;
  const last = text.charCodeAt(cutoff - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? cutoff - 1 : cutoff;
  return `${text.slice(0, end)}…`;
}

/** A staff evidence card: attribution first, content second, durable IDs and links last. */
function messageCard(input: MessageCardInput, now: number): ContainerBuilder {
  const from = input.authorId ? mention(input.authorId) : 'unknown (not cached)';
  const deletedBy = input.deleterId ? `    **Deleted by:** ${mention(input.deleterId)}` : '';
  const header = `### ${input.title}\n**From:** ${from}    **In:** <#${input.channelId}>${deletedBy}`;
  const footer = `-# ${input.authorId ? `Author: \`${input.authorId}\` | ` : ''}${input.deleterId ? `Deleter: \`${input.deleterId}\` | ` : ''}Message ID: \`${input.messageId}\`\n-# ${time(now)}`;
  const result = card(input.accent, header);
  if (input.body !== undefined) {
    result
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true),
      )
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(clipMessageBody(input.body)));
  }
  result.addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));

  const buttons: ButtonBuilder[] = [];
  if (input.authorId) {
    buttons.push(
      new ButtonBuilder()
        .setLabel('Get User ID')
        .setCustomId(encodeMessageUserId(input.authorId))
        .setStyle(ButtonStyle.Secondary),
    );
  }
  buttons.push(
    new ButtonBuilder()
      .setLabel(input.jumpLabel)
      .setStyle(ButtonStyle.Link)
      .setURL(
        `https://discord.com/channels/${input.guildId}/${input.channelId}/${input.messageId}`,
      ),
  );
  return result.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(buttons),
  );
}

function attachmentLine(label: string, names: readonly string[] | undefined): string {
  return names?.length ? `\n**${label}:** ${staffText(names.join(', '))}` : '';
}

function withMessageFiles(
  result: ContainerBuilder,
  { files = [], missing }: { files?: MessageLogFile[]; missing?: string[] },
): ContainerBuilder {
  const images = files.filter(({ image }) => image);
  if (images.length) {
    result.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        images.map(({ name, spoiler }) =>
          new MediaGalleryItemBuilder()
            .setURL(`attachment://${name}`)
            .setSpoiler(spoiler ?? false)
            .setDescription(
              spoiler ? 'Spoiler image from the logged message' : 'Image from the logged message',
            ),
        ),
      ),
    );
  }
  for (const file of files) {
    if (file.image) continue;
    result.addFileComponents(
      new FileBuilder().setURL(`attachment://${file.name}`).setSpoiler(file.spoiler ?? false),
    );
  }
  if (missing?.length) {
    result.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        clipMessageBody(attachmentLine('Attachments unavailable', missing).trimStart()),
      ),
    );
  }
  return result;
}

const reminderVia = {
  slash: '/remind',
  // The server's prefix can change later, so the card names the command, not what was typed.
  prefix: 'the remind prefix command',
} as const;

/** What a moderator needs to judge text the bot will post later: who, where, when, and the text. */
function reminderCard(
  event: Extract<ModEvent, { type: 'reminder_created' }>,
  now: number,
): ContainerBuilder {
  const how =
    event.via === 'menu'
      ? `"Remind me"${event.sourceUrl ? ` on ${event.sourceUrl}` : ''}`
      : reminderVia[event.via];
  const header = [
    '### Reminder set',
    `**For:** ${mention(event.userId)}    **Reminder:** #${event.reminderId}    **In:** <#${event.channelId}>`,
    `**Due:** <t:${Math.floor(event.dueAt / 1000)}:f>${event.intervalMs === null ? '' : `    **Repeats:** every ${durationText(event.intervalMs)}`}`,
    `**Set with:** ${how}`,
  ].join('\n');
  return card(accents.brand, header)
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true),
    )
    .addTextDisplayComponents(
      // A "Remind me" without a note has no text, and a text display cannot be empty.
      new TextDisplayBuilder().setContent(
        event.text === '' ? '-# (no note: see the link above)' : clipMessageBody(event.text),
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# <t:${Math.floor(now / 1000)}:f>`),
    );
}

export function modLogCard(event: ModEvent, now: number): ContainerBuilder {
  switch (event.type) {
    case 'giveaway_created':
    case 'giveaway_ended':
    case 'giveaway_rerolled':
    case 'giveaway_cancelled':
    case 'giveaway_edited':
    case 'giveaway_entrant_removed':
      return giveawayModCard(event, now);
    case 'case':
      return caseCard(event, now);
    case 'reminder_created':
      return reminderCard(event, now);
    case 'antinuke':
      return build(
        accents.error,
        nukeReportTitle(event.report),
        nukeReportLines(event.report, 'log'),
        now,
      );
    case 'antinuke_protection':
      return build(accents.error, event.title, event.lines, now);
    case 'antinuke_restored':
      return build(
        accents.win,
        event.kept ? 'Anti-nuke: restore unfinished' : 'Anti-nuke: restored',
        [
          event.actorId === event.userId
            ? event.kept
              ? `${who(event.userId)} started lifting their own quarantine; it stays open`
              : `${who(event.userId)} lifted their own quarantine`
            : `${mention(event.actorId)} lifted the quarantine of ${who(event.userId)}`,
          ...(!event.inServer
            ? ['They are no longer in the server, so no roles were given back.']
            : []),
          ...(event.added.length ? [`**Given back:** ${restoreRoleMentions(event.added)}`] : []),
          ...(event.held.length ? [`**Already held:** ${restoreRoleMentions(event.held)}`] : []),
          ...event.skipped
            .slice(0, antinukeLimits.rolesShown)
            .map(({ id, why }) => `**Not given back:** <@&${id}>: ${why}`),
          ...(event.skipped.length > antinukeLimits.rolesShown
            ? [`${event.skipped.length - antinukeLimits.rolesShown} more not given back.`]
            : []),
          ...(event.inServer && !event.added.length && !event.held.length && !event.skipped.length
            ? ['No roles needed giving back.']
            : []),
        ],
        now,
      );
    case 'appeal_decided':
      return build(
        event.decision === 'accepted' ? accents.win : accents.loss,
        event.decision === 'accepted' ? 'Appeal accepted' : 'Appeal denied',
        [
          `${who(event.actorId)} ${event.decision} the appeal of ${who(event.userId)} against ban case #${event.banCaseId}${event.decision === 'accepted' ? '; the ban was already lifted, so nothing was undone' : ''}.`,
          ...(event.reason ? [`**Reason:** ${staffText(event.reason)}`] : []),
          event.notified
            ? '-# The user was told by DM.'
            : "-# I couldn't DM the user the decision.",
        ],
        now,
      );
    case 'escalation_skipped':
      return build(
        accents.gold,
        'Escalation skipped',
        [
          `**Member:** ${who(event.userId)}`,
          `**Moderator:** ${who(event.actorId)}`,
          `**Warning:** case #${event.warningCaseId}, making ${plural(event.warnings, 'active warning')}`,
          `**Rule:** ${escalationActionText(event.rule)}`,
          `**Why:** ${escalationSkipText(event, 'log')}`,
          `The warning stands. If the rule should still apply, use \`/${event.rule.action}\` by hand.`,
        ],
        now,
      );
    case 'temp_ban_kept':
      return build(
        accents.gold,
        'Timed ban not lifted',
        [
          `**Member:** ${who(event.userId)}`,
          '**Moderator:** automatic',
          event.why === 'replaced'
            ? `The ban from case #${event.caseId} was due to end, but Discord now holds a different ban for this user, so I left it in place.`
            : `The ban from case #${event.caseId} was due to end, but I can't tell it from a newer ban. Discord's audit log needs **View Audit Log** and keeps 45 days. To be safe I left it in place.`,
          `If the ban should end, lift it with \`/unban user-id:${event.userId}\`.`,
        ],
        now,
      );
    case 'temp_ban_blocked':
      return build(
        accents.error,
        "Timed bans can't be lifted",
        [
          '**Moderator:** automatic',
          `${plural(event.waiting, 'timed ban')} ${event.waiting === 1 ? 'is' : 'are'} due or waiting, but I can't read the ban list: I need **Ban Members**.`,
          `Grant it to my role in Server Settings > Roles; I try again ${time(event.retryAt)} and every hour after that. Until then nothing is lifted.`,
          'Or lift a ban by hand with `/unban`. This card is posted once until the bans can be read again.',
        ],
        now,
      );
    case 'gate_kicks': {
      const named = event.userIds.map(mention).join(' ');
      const more = event.kicked - event.userIds.length;
      return build(
        event.failed > 0 || event.notKicked > 0 ? accents.loss : accents.gold,
        'Join gate burst',
        [
          '**Moderator:** automatic',
          `Many accounts younger than ${plural(event.minAgeDays, 'day')} joined in a short time. The first ones have their own case cards; this covers the rest.`,
          ...(event.kicked > 0
            ? [
                `**Kicked:** ${plural(event.kicked, 'account')}: ${named}${more > 0 ? ` and ${more} more` : ''}`,
              ]
            : []),
          ...(event.failed > 0
            ? [
                `**Failed or unconfirmed:** ${plural(event.failed, 'kick')}. Find them with \`/history\` and Discord's audit log.`,
              ]
            : []),
          ...(event.notKicked > 0
            ? [
                `**Not kicked:** ${plural(event.notKicked, 'account')}: I lack Kick Members, their role is above mine, or staff were acting on them.`,
              ]
            : []),
          '-# Only the first few kicked in a burst get a DM.',
        ],
        now,
      );
    }
    case 'mass_ban': {
      const { banned, failed, unknown, firstCaseId, lastCaseId } = event;
      const group = (label: string, ids: string[]) =>
        ids.length > 0
          ? [`**${label} (${ids.length}):** ${mentionList(ids, raidLimits.usersShown)}`]
          : [];
      return build(
        accents.error,
        `Mass ban · ${plural(banned.length, 'user')} banned`,
        [
          `**Moderator:** ${who(event.actorId)}`,
          firstCaseId === lastCaseId
            ? `**Case:** #${firstCaseId}`
            : `**Cases:** #${firstCaseId} to #${lastCaseId}, one per user`,
          `**Reason:** ${staffText(event.reason)}`,
          ...(event.deleteHours > 0
            ? [`**Messages deleted:** the last ${plural(event.deleteHours, 'hour')}`]
            : []),
          ...group('Banned', banned),
          ...group('Failed', failed),
          ...group('Unconfirmed', unknown),
          ...(unknown.length > 0
            ? ["Discord's answer was lost for these. Check the ban list; they are not sent again."]
            : []),
          ...(event.saved
            ? []
            : ["I couldn't save these results. The cases become **unconfirmed** when I restart."]),
          '-# From `/raid ban`. Nobody was sent a DM.',
        ],
        now,
      );
    }
    case 'raid_pause': {
      const what = [...(event.invites ? ['invites'] : []), ...(event.dms ? ['DMs'] : [])];
      return build(
        event.until === undefined ? accents.win : accents.gold,
        `Raid tools: ${what.join(' and ')} ${event.until === undefined ? 'resumed' : 'paused'}`,
        [
          `**Moderator:** ${who(event.actorId)}`,
          ...(event.until === undefined ? [] : [`**Until:** ${time(event.until)}`]),
        ],
        now,
      );
    }
    case 'case_edited':
      return caseEditedCard(event, now);
    case 'member_joined':
      return build(
        event.isNew ? accents.gold : accents.brand,
        event.bot ? 'Bot joined' : 'Member joined',
        [
          `**${event.bot ? 'Bot' : 'Member'}:** ${who(event.userId)}`,
          `**Account age:** ${spanText(now - event.accountCreatedAt)}${event.isNew ? ' (new account)' : ''}, created ${time(event.accountCreatedAt)}`,
          `**Earlier cases:** ${event.cases === 0 ? 'none' : `${event.cases}. See \`/history user-id:${event.userId}\`.`}`,
        ],
        now,
      );
    case 'member_left':
      return build(
        accents.brand,
        event.bot ? 'Bot left' : 'Member left',
        [
          `**${event.bot ? 'Bot' : 'Member'}:** ${who(event.userId)}`,
          event.joinedAt === null
            ? "**Member for:** unknown, I hadn't seen them since I last started"
            : `**Member for:** ${spanText(event.leftAt - event.joinedAt)}, since ${time(event.joinedAt)}`,
        ],
        now,
      );
    case 'member_burst':
      return memberBurstCard(event, now);
    case 'cases_unconfirmed': {
      const listed = event.ids.map((id) => `#${id}`);
      if (event.count > event.ids.length) listed.push(`and ${event.count - event.ids.length} more`);
      return build(
        accents.loss,
        `${plural(event.count, 'more unconfirmed case', 'more unconfirmed cases')}`,
        [
          'These were still pending when the bot restarted and are now marked unknown.',
          `**Cases:** ${listed.join(', ')}`,
          "Check Discord's audit log and `/case` for each.",
        ],
        now,
      );
    }
    case 'audit_action':
      return build(
        auditAccents[event.action],
        auditTitles[event.action],
        [
          `**Member:** ${who(event.targetId)}`,
          `**Moderator:** ${who(event.actorId)}`,
          ...(event.until === undefined ? [] : [`**Until:** ${time(event.until)}`]),
          `-# From Discord's audit log, not a Tincazz case · entry \`${event.auditId}\``,
        ],
        now,
      );
    case 'automod':
      return build(
        event.actions.some((action) => action.kind === 'timeout') ? accents.gold : accents.loss,
        `AutoMod · ${event.ruleName === undefined ? 'a rule' : staffText(event.ruleName)}`,
        [
          `**Member:** ${who(event.userId)}`,
          `**Channel:** <#${event.channelId}>`,
          `**Action:** ${sentence(event.actions.map(autoModAction))}`,
          ...(event.ruleName === undefined ? [`-# Rule \`${event.ruleId}\``] : []),
        ],
        now,
      );
    case 'message_deleted':
      return withMessageFiles(
        messageCard(
          {
            accent: accents.error,
            title: 'Message Deleted',
            authorId: event.authorId,
            deleterId: event.deleterId,
            guildId: event.guildId,
            channelId: event.channelId,
            messageId: event.messageId,
            body: event.text,
            jumpLabel: 'Jump to Context',
          },
          now,
        ),
        event,
      );
    case 'message_edited':
      return withMessageFiles(
        messageCard(
          {
            accent: accents.brand,
            title: 'Message Edited',
            authorId: event.authorId,
            guildId: event.guildId,
            channelId: event.channelId,
            messageId: event.messageId,
            body: `**Before**\n${event.before ?? '(unavailable)'}\n\n**After**\n${event.after ?? '(unavailable)'}${attachmentLine('Removed files', event.removed)}${attachmentLine('Added files', event.added)}`,
            jumpLabel: 'Jump to Message',
          },
          now,
        ),
        event,
      );
    case 'messages_bulk_deleted':
      return withMessageFiles(
        build(
          accents.loss,
          'Messages bulk deleted',
          [
            `**Channel:** <#${event.channelId}>`,
            `**Messages:** ${event.count.toLocaleString('en-US')}`,
          ],
          now,
        ),
        event,
      );
    case 'honeypot_kick':
      return build(
        accents.loss,
        'Honeypot kick',
        [
          `${mention(event.userId)} was kicked for triggering the honeypot in <#${event.channelId}>`,
          `User ID: ${event.userId} · Created: ${discordTime(event.createdAt)}${event.joinedAt === undefined ? '' : ` · Joined: ${discordTime(event.joinedAt)}`}`,
          ...(event.viaApp
            ? [
                `Posted through the app ${mention(event.viaApp.appId)}${event.viaApp.appMessageDeleted ? '' : ': its message could not be deleted'}`,
              ]
            : []),
          ...(event.dmSent ? [] : ['DM not delivered']),
          ...(event.unbanFailed ? ['⚠️ still banned, unban failed'] : []),
        ],
        now,
      );
    case 'honeypot_failed':
      return build(
        accents.error,
        'Honeypot failed',
        [
          `Could not softban ${mention(event.userId)} after they posted in <#${event.channelId}>: ${event.reason}`,
          event.messageDeleted ? 'Their message was deleted' : 'Their message could not be deleted',
        ],
        now,
      );
    case 'role_run_finished':
      return build(
        event.stopped || event.failed > 0 ? accents.loss : accents.brand,
        event.retro ? 'Always-role pass finished' : 'Role run finished',
        [
          roleRunLine(event),
          `Changed: ${event.changed}, skipped: ${event.skipped}, failed: ${event.failed}`,
          ...(event.stopped ? [`Stopped: ${short(event.stopped)}`] : []),
        ],
        now,
      );
    case 'role_member_changed':
      return build(
        accents.brand,
        event.action === 'add' ? 'Role added' : 'Role removed',
        [
          `${mention(event.actorId)} ${event.action === 'add' ? 'added' : 'removed'} <@&${event.roleId}> ${event.action === 'add' ? 'to' : 'from'} ${mention(event.userId)}`,
        ],
        now,
      );
    case 'alwaysrole_restored':
      return build(
        accents.brand,
        'Always-role restored',
        [
          `Gave ${event.roleIds.map((id) => `<@&${id}>`).join(' ')} back to ${mention(event.userId)}`,
        ],
        now,
      );
    case 'alwaysrole_swept':
      return build(
        event.failed > 0 ? accents.loss : accents.brand,
        'Always-role hourly pass',
        [`Changed: ${event.changed}, failed: ${event.failed}`],
        now,
      );
    case 'ai_chat_failed':
      return build(
        accents.error,
        'AI chat could not answer',
        [
          `A question from ${mention(event.userId)} in <#${event.channelId}> got no answer: ${aiChatFailureText(event.reason)}`,
          ...(event.reason.detail ? [aiChatDetailText(event.reason.detail)] : []),
        ],
        now,
      );
  }
}
