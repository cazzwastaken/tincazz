import {
  audienceGaps,
  type ChannelFacts,
  guardNote,
  type IneligibleReason,
} from './eligibility.js';
import type { HallChannelInfo } from './port.js';

/** Names listed per reason before the rest are only counted. */
const maxNamed = 10;

/** Skips that staff did not ask for, so they are worth a notice. The others are deliberate. */
export const noticedReasons: readonly IneligibleReason[] = [
  'hall-unavailable',
  'nsfw-to-sfw',
  'audience-mismatch',
];

function names(ids: readonly string[], facts: readonly ChannelFacts[]): string {
  const everyone = facts.find((f) => f.everyoneId !== undefined)?.everyoneId;
  // Members are the allowed ones, plus those denied by name: denied, but neither a role nor
  // @everyone.
  const members = new Set(
    facts.flatMap(({ overwrites }) => [
      ...(overwrites?.allowedMembers ?? []),
      ...(overwrites?.denied.filter(
        (id) => id !== everyone && !overwrites.deniedRoles.includes(id),
      ) ?? []),
    ]),
  );
  const named = ids.slice(0, maxNamed).map((id) => {
    if (id === everyone) return '@everyone';
    return members.has(id) ? `<@${id}>` : `<@&${id}>`;
  });
  const more = ids.length - named.length;
  return more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
}

/** Why a guard blocked `source`, in lines staff can act on. */
export function blockedReasons(
  reason: IneligibleReason,
  source: ChannelFacts,
  hall: ChannelFacts,
): string[] {
  const gaps = reason === 'audience-mismatch' ? audienceGaps(source, hall) : undefined;
  if (!gaps) return [guardNote(reason).text];
  const from = `<#${source.parentId ?? source.id}>`;
  const to = `<#${hall.id}>`;
  const list = (ids: readonly string[]) => names(ids, [source, hall]);
  const namedMembers = new Set(hall.overwrites?.allowedMembers);
  const everyone = hall.everyoneId ?? source.everyoneId;
  const extraRoles = gaps.extra.filter((id) => id !== everyone && !namedMembers.has(id));
  const extraMembers = gaps.extra.filter((id) => namedMembers.has(id));
  return [
    everyone !== undefined &&
      gaps.extra.includes(everyone) &&
      `@everyone can open ${to} and is blocked from ${from}.`,
    extraRoles.length > 0 &&
      `Checked with @everyone alone, ${list(extraRoles)} can open ${to} but cannot open ${from}.`,
    extraMembers.length > 0 &&
      `Member overwrites in ${to} may give ${list(extraMembers)} access beyond ${from}.`,
    gaps.undenied.length > 0 &&
      `Hidden from these in ${from}, so ${to} must deny View Channel too: ${list(gaps.undenied)}`,
    gaps.unmatchedAllows.length > 0 &&
      `Allowed into ${to} by an overwrite, but ${from} has no such allow: ${list(gaps.unmatchedAllows)}`,
  ].filter((line): line is string => line !== false);
}

/** The permissions the bot lacks to read a source channel, or to post in the hall. */
export function missingPermissions(can: HallChannelInfo['can'], hall: boolean): string[] {
  return [
    !can.view && 'View Channel',
    !can.readHistory && 'Read Message History',
    hall && !can.send && 'Send Messages',
    hall && !can.attachFiles && 'Attach Files',
  ].filter((name): name is string => name !== false);
}
