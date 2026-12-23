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
import { antinukeSettingsText, nukeReportLines, nukeReportTitle } from '../antinuke/report.js';
import { durationText } from '../duration/index.js';
import { gateAgeText } from '../gate/cards.js';
import { giveawaySettingsChangeText } from '../giveaways/settings.js';
import { members } from '../members/config.js';
import type { ModerationCase } from '../moderation/cases.js';
import {
  escalationActionText,
  escalationRuleText,
  escalationSkipText,
} from '../moderation/escalation-rules.js';
import type { MessageLogFile } from '../moderation/message-attachments.js';
import { staffText } from '../moderation/staff-text.js';
import { ticketChangeText } from '../tickets/log-text.js';
import { accents, card, cleanDisplayName, coins, discordTime, markdownName } from '../ui/index.js';
import { encodeMessageUserId } from './custom-ids.js';
import type {
  AiChatDetail,
  AiChatFailure,
  AuditAction,
  AutoModActionFacts,
  CaseDetail,
  CaseOutcome,
  ConfigEvent,
  EconomyEvent,
  GiveawayEditField,
  GiveawayLogFacts,
  GiveawayModEvent,
  ModEvent,
} from './events.js';

function build(
  accent: number,
  title: string,
  lines: readonly string[],
  now: number,
): ContainerBuilder {
  const time = `-# <t:${Math.floor(now / 1000)}:f>`;
  const text = [`### ${title}`, ...lines, time].join('\n');
  const maxLength = 4000;
  if (text.length <= maxLength) return card(accent, text);
  const cutoff = maxLength - time.length - 2;
  const last = text.charCodeAt(cutoff - 1);
  // Don't cut a surrogate pair in half.
  const end = last >= 0xd800 && last <= 0xdbff ? cutoff - 1 : cutoff;
  return card(accent, `${text.slice(0, end)}…\n${time}`);
}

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

const mention = (id: string) => `<@${id}>`;
/** A user both ways: the mention reads well, the ID survives a departed or uncached user. */
const who = (id: string) => `<@${id}> · \`${id}\``;
/** A channel name (Discord's longest: 100) inside bold text, so no run of `_` turns it italic. */
const channelText = (name: string) => markdownName(name, { maxGraphemes: 100 });
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
const time = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;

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

/** Error text has no length limit, and a card does. */
const short = (text: string) => (text.length > 100 ? `${text.slice(0, 99)}…` : text);

const roleTargetLabels = { humans: 'members', bots: 'bots', both: 'members and bots' } as const;

type RoleRunEvent = Extract<ModEvent, { type: 'role_run_finished' }>;

function roleRunLine(event: RoleRunEvent): string {
  const adding = event.action === 'add';
  const by = event.actorId ? ` (by ${mention(event.actorId)})` : '';
  return `${adding ? 'Adding' : 'Removing'} <@&${event.roleId}> ${adding ? 'to' : 'from'} ${roleTargetLabels[event.target]}${by}`;
}

const clearedSettingLabels = {
  autorole: (id: string) => `Auto-role <@&${id}>`,
  always_role: (id: string) => `Always-role <@&${id}>`,
  jackpot_role: (id: string) => `Jackpot role <@&${id}>`,
  log_channel: (id: string) => `Log channel <#${id}>`,
  honeypot: (id: string) => `Honeypot channel <#${id}>`,
  game_channel: (id: string) => `Game channel <#${id}>`,
  ticket_panel: (id: string) => `Ticket panel channel <#${id}>`,
  ticket_transcripts: (id: string) => `Ticket transcript channel <#${id}>`,
  ticket_parent: (id: string) => `Ticket channel category <#${id}>`,
  ticket_staff_role: (id: string) => `Ticket staff role <@&${id}>`,
  ai_chat_channel: (id: string) => `AI chat channel <#${id}>`,
  ai_chat_bypass_role: (id: string) => `AI chat bypass role <@&${id}>`,
  hall_of_fame: (id: string) => `Hall of Fame channel <#${id}>`,
  hall_allowed: (id: string) => `Hall of Fame allowed channel <#${id}>`,
  appeals_ping_role: (id: string) => `Appeals ping role <@&${id}>`,
  join_gate: (_id: string) => "The join gate's Verify panel",
  appeals: (id: string) => `Appeals channel <#${id}>`,
  giveaway_manager_role: (id: string) => `Giveaway manager role <@&${id}>`,
  giveaway_ping_role: (id: string) => `Giveaway ping role <@&${id}>`,
  giveaway_blocked_role: (id: string) => `Giveaway blocked role <@&${id}>`,
} as const;

/** Most users a giveaway card lists by name; a giveaway has at most 25 winners. */
const giveawayListed = 25;

/** A prize as one line (the longest is 100 characters), shown as typed but never as markup. */
const prizeText = (prize: string) =>
  staffText(cleanDisplayName(prize, { maxGraphemes: 100, fallback: '(no prize text)' })).replace(
    // `staffText` only escapes a whole `[text](url)`; a lone `[` could still pair with the `](` of
    // another prize on the same line (an edit's `old → new`), so escape every live one.
    /(\\*)\[/gu,
    (match, slashes: string) => (slashes.length % 2 === 0 ? `${slashes}\\[` : match),
  );

/** Users as mentions with their IDs, the first `giveawayListed` of them. */
function giveawayUsers(ids: readonly string[]): string {
  const shown = ids.slice(0, giveawayListed).map(who).join(', ');
  const more = ids.length - giveawayListed;
  return more > 0 ? `${shown} and ${plural(more, 'more', 'more')}` : shown;
}

const giveawayRef = (event: GiveawayLogFacts) =>
  `giveaway #${event.giveawayId} in <#${event.channelId}>`;

const editLabels: Record<GiveawayEditField, string> = {
  prize: 'prize',
  description: 'description',
  winnerCount: 'winners',
  endsAt: 'end time',
  repeat: 'repeat',
};

const repeatText = (ms: number | null) => (ms ? `every ${durationText(ms)}` : 'off');

function giveawayModCard(event: GiveawayModEvent, now: number): ContainerBuilder {
  const prize = `**Prize:** ${prizeText(event.prize)}`;
  switch (event.type) {
    case 'giveaway_created': {
      const noun = event.kind === 'drop' ? 'drop' : 'giveaway';
      const scheduled = event.startsAt !== null;
      return build(
        accents.brand,
        `${event.kind === 'drop' ? 'Drop' : 'Giveaway'} ${scheduled ? 'scheduled' : 'created'}`,
        [
          `${mention(event.actorId)} ${scheduled ? 'scheduled' : 'started'} ${noun} #${event.giveawayId} in <#${event.channelId}>`,
          prize,
          [
            `**Winners:** ${event.winnerCount}`,
            ...(event.startsAt !== null ? [`**Starts:** ${time(event.startsAt)}`] : []),
            `**Ends:** ${time(event.endsAt)}`,
          ].join(' · '),
          ...(event.coinPrize
            ? [
                `**Coins:** ${coins(event.coinPrize)} each, up to ${coins(event.coinPrize * event.winnerCount)} in total`,
              ]
            : []),
          ...(event.repeatEveryMs ? [`**Repeats:** ${repeatText(event.repeatEveryMs)}`] : []),
          ...(event.sponsorId ? [`**Sponsor:** ${who(event.sponsorId)}`] : []),
        ],
        now,
      );
    }
    case 'giveaway_ended': {
      if (event.winners === undefined) {
        return build(
          accents.brand,
          'Giveaway ended early',
          [
            event.actorId
              ? `${mention(event.actorId)} ended ${giveawayRef(event)} early; the draw follows shortly`
              : `Giveaway #${event.giveawayId} in <#${event.channelId}> ended; the draw follows shortly`,
            prize,
          ],
          now,
        );
      }
      const { winners } = event;
      const entries =
        event.entryCount === undefined
          ? ''
          : ` from ${plural(event.entryCount, 'entrant', 'entrants')}`;
      const early = event.actorId ? `, ended early by ${mention(event.actorId)}` : '';
      return build(
        winners.length > 0 ? accents.gold : accents.loss,
        'Giveaway drawn',
        [
          `Giveaway #${event.giveawayId} in <#${event.channelId}> was drawn${entries}${early}`,
          prize,
          winners.length > 0
            ? `**Winners (${winners.length} of ${event.winnerCount}):** ${giveawayUsers(winners)}`
            : event.missingRoleIds
              ? `Nobody could qualify: the required role (ID ${event.missingRoleIds.join(', ')}) no longer exists.`
              : 'Nobody eligible entered, so nobody won.',
          ...(event.coinPrize && winners.length > 0
            ? [
                `Each winner was paid ${coins(event.coinPrize)} coins (${coins(event.coinPrize * winners.length)} in total).`,
              ]
            : []),
          ...(event.poolHash ? [`-# Pool fingerprint \`${event.poolHash}\``] : []),
        ],
        now,
      );
    }
    case 'giveaway_rerolled': {
      const unfilled = event.replaced.length - event.winners.length;
      return build(
        accents.brand,
        event.actorId ? 'Giveaway rerolled' : 'Giveaway winners redrawn',
        [
          event.actorId
            ? `${mention(event.actorId)} rerolled ${giveawayRef(event)} (round ${event.round})`
            : `The claim window of ${giveawayRef(event)} ran out, so unclaimed winners were redrawn (round ${event.round})`,
          prize,
          `**Replaced:** ${event.replaced.length > 0 ? giveawayUsers(event.replaced) : 'nobody'}`,
          `**New winners:** ${event.winners.length > 0 ? giveawayUsers(event.winners) : 'none: nobody eligible was left'}`,
          ...(unfilled > 0
            ? [`${plural(unfilled, 'place')} left empty: not enough eligible entrants.`]
            : []),
          ...(event.poolHash ? [`-# Pool fingerprint \`${event.poolHash}\``] : []),
        ],
        now,
      );
    }
    case 'giveaway_entrant_removed':
      return build(
        accents.loss,
        event.wasEntered ? 'Giveaway entrant removed' : 'Entrant barred from giveaway',
        [
          event.wasEntered
            ? `${mention(event.actorId)} removed ${who(event.userId)} from ${giveawayRef(event)}`
            : `${mention(event.actorId)} barred ${who(event.userId)} from entering ${giveawayRef(event)}`,
          prize,
        ],
        now,
      );
    case 'giveaway_cancelled':
      return build(
        accents.loss,
        'Giveaway cancelled',
        [
          event.actorId
            ? `${mention(event.actorId)} cancelled ${giveawayRef(event)}`
            : `Tincazz cancelled ${giveawayRef(event)}${event.reason ? `: ${short(event.reason)}` : ''}`,
          prize,
          'Nobody won; the entries stay on record.',
        ],
        now,
      );
    case 'giveaway_edited': {
      const changed = new Set(event.fields);
      return build(
        accents.brand,
        'Giveaway edited',
        [
          `${mention(event.actorId)} edited ${giveawayRef(event)}: ${event.fields.map((field) => editLabels[field]).join(', ') || 'nothing'}`,
          changed.has('prize') && event.previousPrize !== undefined
            ? `**Prize:** ${prizeText(event.previousPrize)} → ${prizeText(event.prize)}`
            : prize,
          ...(changed.has('description') ? ['The description changed.'] : []),
          ...(changed.has('winnerCount') ? [`**Winners:** ${event.winnerCount}`] : []),
          ...(changed.has('endsAt') ? [`**Ends:** ${time(event.endsAt)}`] : []),
          ...(changed.has('repeat') ? [`**Repeats:** ${repeatText(event.repeatEveryMs)}`] : []),
        ],
        now,
      );
    }
  }
}

export function economyLogCard(event: EconomyEvent, now: number): ContainerBuilder {
  switch (event.type) {
    case 'admin_adjust':
      return build(
        accents.brand,
        event.action === 'give' ? 'Coins given' : 'Coins taken',
        [
          `${mention(event.actorId)} ${event.action === 'give' ? 'gave' : 'took'} ${coins(event.amount)} coins ${event.action === 'give' ? 'to' : 'from'} ${mention(event.userId)}`,
          `Reason: ${event.reason}`,
          `New balance: ${coins(event.balance)}`,
        ],
        now,
      );
    case 'jackpot':
      return build(
        accents.gold,
        'Jackpot',
        [
          `${mention(event.userId)} hit the jackpot with a ${coins(event.bet)} bet`,
          `Payout: ${coins(event.payout)} (pot ${coins(event.potWon)})`,
          event.roleAssigned ? 'Jackpot role assigned' : 'Jackpot role not assigned',
        ],
        now,
      );
    case 'member_departed':
      return build(
        accents.loss,
        'Member departed',
        [
          `${mention(event.userId)} left with ${coins(event.balance)} coins`,
          `Wallet purged <t:${Math.floor(event.purgeAt / 1000)}:R>`,
        ],
        now,
      );
    case 'member_restored':
      return build(
        accents.brand,
        'Member restored',
        [`${mention(event.userId)} returned, wallet restored with ${coins(event.balance)} coins`],
        now,
      );
    case 'reconcile_summary': {
      const listed =
        event.purged.length > members.maxListedPurges
          ? `Purged ${event.purged.length} wallets`
          : event.purged.length > 0
            ? `Purged: ${event.purged.map(mention).join(' ')}`
            : 'Purged: none';
      return build(
        event.purged.length > 0 ? accents.loss : accents.brand,
        'Member reconciliation',
        [
          `Departed: ${event.departed}, restored: ${event.restored}`,
          listed,
          `Coins removed: ${coins(event.coinsRemoved)}`,
        ],
        now,
      );
    }
    case 'giveaway_payout':
      return build(
        accents.gold,
        'Giveaway coins paid',
        [
          `Giveaway #${event.giveawayId} paid ${coins(event.coinsEach)} coins to each of ${plural(event.winners.length, 'winner')}: ${coins(event.total)} in total`,
          `**Prize:** ${prizeText(event.prize)}`,
          `**Winners:** ${giveawayUsers(event.winners)}`,
        ],
        now,
      );
  }
}

const dmDefaults = ({ notify, includeReason }: { notify: boolean; includeReason: boolean }) =>
  notify ? `on, ${includeReason ? 'with' : 'without'} the reason` : 'off';

export function configLogCard(event: ConfigEvent, now: number): ContainerBuilder {
  switch (event.type) {
    case 'tickets_changed': {
      const { title, lines } = ticketChangeText(event.change, mention(event.actorId));
      return build(accents.brand, title, lines, now);
    }
    case 'giveaway_settings_changed': {
      const { title, lines } = giveawaySettingsChangeText(event.change, mention(event.actorId));
      return build(accents.brand, title, lines, now);
    }
    case 'antinuke_enabled':
      return build(
        accents.brand,
        event.previous?.enabled ? 'Anti-nuke changed' : 'Anti-nuke on',
        [
          `${mention(event.actorId)} turned anti-nuke on: ${antinukeSettingsText(event.settings)}`,
          ...(event.previous?.enabled
            ? [`Previously ${antinukeSettingsText(event.previous)}`]
            : []),
        ],
        now,
      );
    case 'antinuke_disabled':
      return build(
        accents.brand,
        'Anti-nuke off',
        [
          `${mention(event.actorId)} turned anti-nuke off. Existing quarantines stay until \`/antinuke restore\`.`,
        ],
        now,
      );
    case 'antinuke_trusted':
    case 'antinuke_untrusted':
      return build(
        accents.brand,
        event.type === 'antinuke_trusted' ? 'Anti-nuke trust added' : 'Anti-nuke trust removed',
        [
          event.type === 'antinuke_trusted'
            ? `${mention(event.actorId)} trusted ${who(event.userId)}: anti-nuke still alerts on their actions but won't quarantine them`
            : `${mention(event.actorId)} stopped trusting ${who(event.userId)}: anti-nuke can quarantine them again`,
        ],
        now,
      );
    case 'moderation_dm_changed':
      return build(
        accents.brand,
        'Moderation DMs changed',
        [
          `${mention(event.actorId)} changed DMs to punished members from **${dmDefaults(event.from)}** to **${dmDefaults(event.to)}**`,
        ],
        now,
      );
    case 'escalation_rule_set':
      return build(
        accents.brand,
        'Warning escalation rule set',
        [
          `${mention(event.actorId)} set **${escalationRuleText(event.rule)}**${event.previous ? ` instead of **${escalationActionText(event.previous)}**` : ''}`,
        ],
        now,
      );
    case 'escalation_rule_removed':
      return build(
        accents.brand,
        'Warning escalation rule removed',
        [`${mention(event.actorId)} removed **${escalationRuleText(event.rule)}**`],
        now,
      );
    case 'autorole_added':
    case 'autorole_removed':
      return build(
        accents.brand,
        event.type === 'autorole_added' ? 'Auto-role added' : 'Auto-role removed',
        [
          `${mention(event.actorId)} ${event.type === 'autorole_added' ? 'added' : 'removed'} <@&${event.roleId}> for ${event.target}`,
        ],
        now,
      );
    case 'log_channel_set':
      return build(
        accents.brand,
        'Log channel set',
        [
          `${mention(event.actorId)} set the ${event.kind} log to <#${event.toChannelId}>`,
          ...(event.fromChannelId ? [`Previously <#${event.fromChannelId}>`] : []),
        ],
        now,
      );
    case 'log_channel_cleared':
      return build(
        accents.brand,
        'Log channel cleared',
        [`${mention(event.actorId)} cleared the ${event.kind} log (was <#${event.fromChannelId}>)`],
        now,
      );
    case 'message_logs_mode_changed':
      return build(
        accents.brand,
        'Message logging changed',
        [
          `${mention(event.actorId)} changed message logging from **${event.from}** to **${event.to}**`,
        ],
        now,
      );
    case 'jackpot_role_set':
      return build(
        accents.brand,
        'Jackpot role set',
        [
          `${mention(event.actorId)} set the jackpot role to <@&${event.roleId}>`,
          ...(event.previousRoleId ? [`Previously <@&${event.previousRoleId}>`] : []),
        ],
        now,
      );
    case 'jackpot_role_cleared':
      return build(
        accents.brand,
        'Jackpot role cleared',
        [`${mention(event.actorId)} cleared the jackpot role (was <@&${event.roleId}>)`],
        now,
      );
    case 'prefix_set':
      return build(
        accents.brand,
        'Command prefix set',
        [
          `${mention(event.actorId)} set the prefix for prefix commands to \`${event.prefix}\``,
          `Previously \`${event.previous ?? event.defaultPrefix}\`${event.previous ? '' : ' (the default)'}`,
        ],
        now,
      );
    case 'prefix_cleared':
      return build(
        accents.brand,
        'Command prefix reset',
        [
          `${mention(event.actorId)} reset the prefix for prefix commands to the default \`${event.defaultPrefix}\` (was \`${event.previous}\`)`,
        ],
        now,
      );
    case 'game_channel_allowed':
    case 'game_channel_removed': {
      const allowed = event.type === 'game_channel_allowed';
      return build(
        accents.brand,
        allowed ? 'Game channel allowed' : 'Game channel removed',
        [
          `${mention(event.actorId)} ${allowed ? 'added' : 'removed'} <#${event.channelId}> ${allowed ? 'to' : 'from'} the game channel list`,
        ],
        now,
      );
    }
    case 'ai_chat_toggled':
      return build(
        accents.brand,
        event.enabled ? 'AI chat turned on' : 'AI chat turned off',
        [`${mention(event.actorId)} turned AI chat ${event.enabled ? 'on' : 'off'}`],
        now,
      );
    case 'ai_chat_context_toggled':
      return build(
        accents.brand,
        event.enabled ? 'AI chat channel context turned on' : 'AI chat channel context turned off',
        [
          `${mention(event.actorId)} turned reading recent channel messages for AI chat ${event.enabled ? 'on' : 'off'}`,
        ],
        now,
      );
    case 'ai_chat_prompt_changed':
      return build(
        accents.brand,
        event.length === 0 ? 'AI chat instructions cleared' : 'AI chat instructions changed',
        [
          event.length === 0
            ? `${mention(event.actorId)} cleared the server's AI chat instructions`
            : `${mention(event.actorId)} set the server's AI chat instructions (${event.length} characters)`,
        ],
        now,
      );
    case 'ai_chat_bypass_role_set':
      return build(
        accents.brand,
        'AI chat bypass role set',
        [
          `${mention(event.actorId)} let <@&${event.roleId}> use AI chat in every channel`,
          ...(event.previousRoleId ? [`Previously <@&${event.previousRoleId}>`] : []),
        ],
        now,
      );
    case 'ai_chat_bypass_role_cleared':
      return build(
        accents.brand,
        'AI chat bypass role cleared',
        [`${mention(event.actorId)} cleared the AI chat bypass role (was <@&${event.roleId}>)`],
        now,
      );
    case 'ai_chat_channel_added':
    case 'ai_chat_channel_removed': {
      const added = event.type === 'ai_chat_channel_added';
      return build(
        accents.brand,
        added ? 'AI chat channel added' : 'AI chat channel removed',
        [
          `${mention(event.actorId)} ${added ? 'added' : 'removed'} <#${event.channelId}> ${added ? 'to' : 'from'} the AI chat channel list`,
        ],
        now,
      );
    }
    case 'game_channels_reset':
      return build(
        accents.brand,
        'Game channels reset',
        [`${mention(event.actorId)} allowed games in every channel`],
        now,
      );
    case 'setting_auto_cleared':
      return build(
        accents.loss,
        'Setting cleared automatically',
        [`${clearedSettingLabels[event.setting](event.id)} was removed`, event.detail],
        now,
      );
    case 'appeals_set':
      return build(
        accents.brand,
        'Appeals on',
        [
          `${mention(event.actorId)} turned ban appeals on: appeals in <#${event.channelId}>, decided by members with Ban Members`,
          ...(event.pingRoleId ? [`New appeals ping <@&${event.pingRoleId}>`] : []),
          ...(event.previousChannelId ? [`Previously <#${event.previousChannelId}>`] : []),
        ],
        now,
      );
    case 'appeals_blocked':
      return build(
        accents.error,
        "Ban appeals can't get through",
        [
          "A banned user's appeal couldn't get through. They were told to try again later.",
          event.problem,
          '-# Posted once until an appeal goes through or `/settings appeals set` runs again.',
        ],
        now,
      );
    case 'appeals_cleared':
      return build(
        accents.brand,
        'Appeals off',
        [
          `${mention(event.actorId)} turned ban appeals off (was <#${event.channelId}>)`,
          ...(event.open > 0
            ? [
                `${plural(event.open, 'open appeal')} stay${event.open === 1 ? 's' : ''} where ${event.open === 1 ? 'it is' : 'they are'} and can still be decided.`,
              ]
            : []),
        ],
        now,
      );
    case 'honeypot_set':
      return build(
        accents.brand,
        'Honeypot set',
        [
          `${mention(event.actorId)} set the honeypot to <#${event.toChannelId}>`,
          ...(event.fromChannelId ? [`Previously <#${event.fromChannelId}>`] : []),
        ],
        now,
      );
    case 'gate_set':
      return build(
        accents.brand,
        'Join gate set',
        [
          `${mention(event.actorId)} set the join gate: the panel in <#${event.channelId}> gives <@&${event.roleId}>`,
          ...(event.previous
            ? [
                `Previously <#${event.previous.channelId}>${event.previous.roleId ? ` with <@&${event.previous.roleId}>` : ''}`,
              ]
            : []),
        ],
        now,
      );
    case 'gate_age':
      return build(
        accents.brand,
        'Join gate age check',
        [
          `${mention(event.actorId)} changed the join gate's age check to: ${gateAgeText(event.to)}`,
          `Previously: ${gateAgeText(event.from)}`,
        ],
        now,
      );
    case 'gate_cleared':
      return build(
        accents.brand,
        'Join gate cleared',
        [
          `${mention(event.actorId)} turned the join gate off${event.channelId ? ` (panel in <#${event.channelId}>${event.roleId ? ` giving <@&${event.roleId}>` : ''})` : ''}`,
          ...(event.minAgeDays > 0 ? ['The age check is off too.'] : []),
          'Members keep the verification role. Check the channel permissions that relied on it.',
        ],
        now,
      );
    case 'honeypot_cleared':
      return build(
        accents.brand,
        'Honeypot cleared',
        [`${mention(event.actorId)} cleared the honeypot (was <#${event.fromChannelId}>)`],
        now,
      );
    case 'honeypot_renamed':
      return build(
        accents.brand,
        'Honeypot renamed',
        [
          `${mention(event.actorId)} renamed the honeypot <#${event.channelId}> to **#${channelText(event.to)}**`,
          `Previously **#${channelText(event.from)}**`,
        ],
        now,
      );
    case 'honeypot_rotation_set':
      return build(
        accents.brand,
        'Honeypot name rotation',
        [
          `${mention(event.actorId)} set the honeypot's name rotation to **${event.to}**`,
          `Previously **${event.from}**`,
        ],
        now,
      );
    case 'honeypot_rotation_blocked':
      return build(
        accents.error,
        'Honeypot rename failed',
        [
          `I couldn't give the honeypot <#${event.channelId}> its scheduled new name: ${event.reason}`,
          'Fix it, or stop the rotation with `/settings honeypot rotate every:off`. No new alert until a rename works.',
        ],
        now,
      );
    case 'hall_set':
      return build(
        accents.brand,
        'Hall of Fame set',
        [
          `${mention(event.actorId)} set the Hall of Fame to <#${event.toChannelId}> (${event.threshold} people)`,
          ...(event.fromChannelId ? [`Previously <#${event.fromChannelId}>`] : []),
        ],
        now,
      );
    case 'hall_cleared':
      return build(
        accents.brand,
        'Hall of Fame cleared',
        [
          `${mention(event.actorId)} cleared the Hall of Fame (was <#${event.fromChannelId}>)`,
          'Existing posts stay where they are',
        ],
        now,
      );
    case 'hall_threshold':
      return build(
        accents.brand,
        'Hall of Fame threshold changed',
        [
          `${mention(event.actorId)} changed the threshold from ${event.from} to ${event.to} people`,
        ],
        now,
      );
    case 'hall_allowed_added':
    case 'hall_allowed_removed':
      return build(
        accents.brand,
        event.type === 'hall_allowed_added'
          ? 'Hall of Fame allowed channel added'
          : 'Hall of Fame allowed channel removed',
        [
          event.type === 'hall_allowed_added'
            ? `${mention(event.actorId)} allowed the Hall of Fame to post messages from <#${event.channelId}>`
            : `${mention(event.actorId)} stopped the Hall of Fame posting messages from <#${event.channelId}>`,
        ],
        now,
      );
    case 'hall_no_allowed_channels':
      return build(
        accents.loss,
        'Hall of Fame has no allowed channels',
        [
          `People are reacting to messages, but nothing can be posted to <#${event.hallChannelId}> because no channel is allowed.`,
          'Use `/settings halloffame allow` to choose the channels and categories messages are posted from.',
        ],
        now,
      );
    case 'alwaysrole_added':
    case 'alwaysrole_removed':
      return build(
        accents.brand,
        event.type === 'alwaysrole_added' ? 'Always-role added' : 'Always-role removed',
        [
          `${mention(event.actorId)} ${event.type === 'alwaysrole_added' ? 'added' : 'removed'} <@&${event.roleId}> as an always-role`,
        ],
        now,
      );
    case 'autorole_failed':
      return build(
        accents.error,
        'Auto-role failed',
        [
          `Could not give roles to ${mention(event.userId)}`,
          ...event.failures.map((f) => `<@&${f.roleId}>: ${f.reason}`),
        ],
        now,
      );
    case 'alwaysrole_restore_stopped':
      return build(
        accents.loss,
        'Always-role restore stopped',
        [
          `<@&${event.roleId}> keeps being removed from ${mention(event.userId)}, so I stopped giving it back for now`,
        ],
        now,
      );
    case 'alwaysrole_failed':
      return build(
        accents.error,
        'Always-role failed',
        [
          `Could not give roles to ${mention(event.userId)}`,
          ...event.failures.map((f) => `<@&${f.roleId}>: ${short(f.reason)}`),
        ],
        now,
      );
    case 'hall_blocked':
      return build(
        accents.loss,
        'Hall of Fame blocked',
        [
          `A [message](https://discord.com/channels/${event.guildId}/${event.channelId}/${event.messageId}) in <#${event.channelId}> got a reaction, but could not be posted.`,
          ...event.reasons,
          'Fix the permissions, or use `/settings halloffame disallow` to stop these notices for this channel.',
        ],
        now,
      );
  }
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
          new MediaGalleryItemBuilder().setURL(`attachment://${name}`).setSpoiler(spoiler ?? false),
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
