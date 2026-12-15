import { type ContainerBuilder, PermissionsBitField } from 'discord.js';
import { accents, longCard, markdownName, serverName } from '../ui/index.js';
import { antinukeLimits } from './config.js';
import type { AntinukeSettings } from './store.js';
import type { NukeAction, NukeSummary } from './tracker.js';

export interface RoleRef {
  id: string;
  name: string;
}

/**
 * A role's name for text shown by name rather than as a mention (the owner's DM, where role
 * mentions don't resolve): `markdownName`, so a role named like a link, an invite or a mention
 * never renders as one (whoever trips anti-nuke can rename roles), and `role <id>` for a name with
 * nothing visible.
 */
export function roleNameText({ id, name }: RoleRef): string {
  return markdownName(name, { maxGraphemes: 100, fallback: `role ${id}` });
}

/**
 * Role names in bold with their IDs (just the ID for a name with nothing visible), at most
 * `rolesShown`, then how many more. Cleaned like `roleNameText`.
 */
export function namedRoles(roles: RoleRef[]): string {
  const names = roles.slice(0, antinukeLimits.rolesShown).map(({ id, name }) => {
    const text = markdownName(name, { maxGraphemes: 100, fallback: '' });
    return text ? `**${text}** (\`${id}\`)` : `\`${id}\``;
  });
  const more = roles.length - names.length;
  return names.join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** What a quarantine did to the actor's roles. */
export interface QuarantineOutcome {
  /** Whether the actor was found in the server; `unknown` when the fetch failed. */
  member: 'found' | 'absent' | 'unknown';
  /** False when the quarantine could not be saved, so nothing was removed. */
  saved: boolean;
  /** Why remaining role removals were stopped mid-quarantine. */
  interrupted?: 'trusted' | 'owner' | 'settings-changed';
  removed: RoleRef[];
  /** Discord refused the removal: the role is still theirs. */
  refused: RoleRef[];
  /** Discord did not confirm the removal; never retried. */
  uncertain: RoleRef[];
  /** Managed by an integration: the bot can't remove them. */
  managed: RoleRef[];
  /** At or above the bot's highest role. */
  above: RoleRef[];
  /** Below the bot, but it lacks Manage Roles. */
  noManageRoles: RoleRef[];
  /** Roles that could not safely be sent for removal. */
  skipped: RoleRef[];
}

/** The alert sent to the mod log and the owner. */
export type NukeReport = {
  actorId: string;
  summary: NukeSummary;
  threshold: number;
  windowSeconds: number;
  /** Dangerous permissions `@everyone` holds, by name. */
  everyone: string[];
} & (
  | { quarantine: QuarantineOutcome; alertReason?: never }
  | {
      quarantine?: never;
      alertReason: 'alert-mode' | 'role-write-busy' | NonNullable<QuarantineOutcome['interrupted']>;
    }
);

/** The settings as one line, such as "quarantine at 5 actions in 60 seconds". */
export function antinukeSettingsText({
  mode,
  threshold,
  windowSeconds,
}: Pick<AntinukeSettings, 'mode' | 'threshold' | 'windowSeconds'>): string {
  return `${mode} at ${threshold.toLocaleString('en-US')} actions in ${windowSeconds.toLocaleString('en-US')} seconds`;
}

const actionNames: Record<NukeAction, [string, string]> = {
  ban: ['ban', 'bans'],
  kick: ['kick', 'kicks'],
  prune: ['member prune', 'member prunes'],
  'channel-delete': ['channel deleted', 'channels deleted'],
  'role-delete': ['role deleted', 'roles deleted'],
};

const plural = (n: number, [one, many]: [string, string]) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** Permission names as Discord shows them, such as `Ban Members`. */
export function permissionNames(bits: bigint): string[] {
  return new PermissionsBitField(bits)
    .toArray()
    .map((name) => name.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

/** What the actor did, such as "6 bans and 2 channels deleted". */
export function summaryText(summary: NukeSummary): string {
  const parts = Object.entries(summary.counts).map(([action, n]) =>
    plural(n, actionNames[action as NukeAction]),
  );
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
    : (parts[0] ?? '');
}

type Audience = 'log' | 'dm';

function roleList(roles: RoleRef[], audience: Audience): string {
  const shown = roles.slice(0, antinukeLimits.rolesShown).map(({ id, name }) =>
    // Role mentions don't resolve in a DM, so the owner gets names.
    audience === 'log' ? `<@&${id}>` : `**${roleNameText({ id, name })}**`,
  );
  const more = roles.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

const alertOnlyText: Record<NonNullable<NukeReport['alertReason']>, string> = {
  'alert-mode':
    '**Alert only:** anti-nuke is set to alert; nothing was changed. If this is unexpected, remove their roles or ban them now.',
  trusted:
    '**Trusted actor:** their actions still count, but anti-nuke did not quarantine them. If this is unexpected, check their roles and remove trust with `/antinuke untrust`.',
  owner: '**Server owner:** anti-nuke did not quarantine them because they own the server.',
  'settings-changed':
    '**Alert only:** quarantine was turned off while this response was in progress; nothing was changed.',
  'role-write-busy':
    '**Alert only:** another anti-nuke role operation was in progress for this member, so no new quarantine was attempted.',
};

const interruptionText: Record<NonNullable<QuarantineOutcome['interrupted']>, string> = {
  trusted: 'this actor became trusted',
  owner: 'this actor became the server owner',
  'settings-changed': 'quarantine was turned off',
};

/** The alert's lines, for the mod log card (with mentions) or the owner's DM (with names). */
export function nukeReportLines(report: NukeReport, audience: Audience): string[] {
  const { actorId, summary, threshold, windowSeconds, quarantine } = report;
  const lines = [
    quarantine
      ? '**Automatic:** Tincazz acted on its own in quarantine mode.'
      : '**Automatic:** Tincazz noticed this on its own.',
    `**Who:** <@${actorId}> · \`${actorId}\``,
    `**What:** ${summaryText(summary)} in ${windowSeconds.toLocaleString('en-US')} seconds (the limit is ${threshold.toLocaleString('en-US')}).`,
  ];
  if (!quarantine) {
    lines.push(alertOnlyText[report.alertReason]);
  } else if (quarantine.member === 'absent') {
    lines.push('They are not in the server, so there were no roles to remove.');
  } else if (quarantine.member === 'unknown') {
    lines.push(
      "**I couldn't read their roles**, so nothing was removed. Remove their roles yourself now.",
    );
  } else if (!quarantine.saved) {
    lines.push(
      "**I couldn't save the quarantine**, so nothing was removed. Remove their roles yourself now.",
    );
  } else {
    const { removed, refused, uncertain, managed, above, noManageRoles, skipped } = quarantine;
    if (removed.length > 0) lines.push(`**Removed:** ${roleList(removed, audience)}`);
    if (refused.length > 0) {
      lines.push(
        `**Discord refused to remove:** ${roleList(refused, audience)}. Remove them yourself.`,
      );
    }
    if (uncertain.length > 0) {
      lines.push(
        `**Not confirmed:** ${roleList(uncertain, audience)}. Check their roles; I won't try again.`,
      );
    }
    if (noManageRoles.length > 0) {
      lines.push(
        `**I need Manage Roles to remove:** ${roleList(noManageRoles, audience)}. Remove them yourself.`,
      );
    }
    if (above.length > 0) {
      lines.push(
        `**At or above my highest role:** ${roleList(above, audience)}. Remove them yourself, and move my role above your staff roles.`,
      );
    }
    if (managed.length > 0) {
      lines.push(
        `**Managed by an integration:** ${roleList(managed, audience)}. Only removing that bot or integration takes these away: kick it, or remove the integration in Server Settings.`,
      );
    }
    if (skipped.length > 0) {
      lines.push(
        `**Skipped before sending:** ${roleList(skipped, audience)}. Check their current roles.`,
      );
    }
    if (quarantine.interrupted) {
      lines.push(
        `**Quarantine stopped:** ${interruptionText[quarantine.interrupted]} while requests were in flight. No further removals were sent.`,
      );
    }
    if (
      !quarantine.interrupted &&
      removed.length +
        refused.length +
        uncertain.length +
        noManageRoles.length +
        skipped.length +
        above.length +
        managed.length ===
        0
    ) {
      lines.push('They hold no role with moderator permissions.');
    }
    lines.push(
      'Their moderation actions through Tincazz are refused until `/antinuke restore`, which gives back only what was removed.',
    );
  }
  if (report.everyone.length > 0) {
    lines.push(
      `⚠️ **\`@everyone\` has ${report.everyone.join(', ')}**, so anyone can do this. Take those away from \`@everyone\` in Server Settings > Roles.`,
    );
  }
  lines.push("-# Check Discord's audit log. Deleted channels and roles are not restored.");
  if (quarantine?.saved) {
    lines.push(
      quarantine.interrupted
        ? '-# Use `/antinuke restore` to end the quarantine.'
        : '-# If this was expected, use `/antinuke restore` and `/antinuke trust`.',
    );
  }
  return lines;
}

/** The alert's title. */
export function nukeReportTitle(report: NukeReport): string {
  return report.quarantine ? 'Anti-nuke: quarantined' : 'Anti-nuke: alert';
}

/**
 * The owner's DM as a card: the alert's lines with role names (role mentions don't resolve in a
 * DM). Long reports are split across displays within Discord's 4,000-character card limit.
 */
export function nukeOwnerCard(report: NukeReport, guildName: string): ContainerBuilder {
  const title = report.quarantine
    ? `### Anti-nuke quarantined someone in ${serverName(guildName)}.`
    : `### Anti-nuke alert in ${serverName(guildName)}.`;
  const text = [title, ...nukeReportLines(report, 'dm')].join('\n');
  return longCard(accents.error, text);
}
