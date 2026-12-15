import { type GuildMember, type MessageCreateOptions, MessageFlags } from 'discord.js';
import { accents, card, serverName } from '../ui/index.js';
import { staffText } from './staff-text.js';

const dmTimeoutMs = 3_000;
const noReason = 'No reason provided.';

export const dmSent = ' DM sent.';
export const unconfirmedDm = " I couldn't confirm delivery of the DM.";
export const unusedReasonDm =
  ' No DM was sent (DMs are off for this action), so `include-reason` had no effect.';

/** The member actions that can DM the member. Notes never do. */
export type DmAction = 'warn' | 'timeout' | 'kick' | 'ban';

/** Whether to DM, as staff chose or the server default says, and with the reason or not. */
export interface DmChoice {
  includeReason: boolean;
  /** Staff set `notify` themselves, so a DM that can't be sent is worth a word in the reply. */
  explicit: boolean;
}

export interface DmNotice {
  action: DmAction;
  server: string;
  caseId: number;
  reason: string;
  includeReason: boolean;
  /** When a timeout or a timed ban ends. */
  until?: number | null;
  /** A warning that escalated: one DM covers both cases. */
  escalation?: {
    action: 'timeout' | 'kick' | 'ban';
    caseId: number;
    warnings: number;
    until?: number | null;
  };
}

const at = (until: number) => `<t:${Math.floor(until / 1000)}:f>`;

/** The accent of a punishment DM: how it lands for the member, not for staff. */
const actionAccents: Record<DmAction, number> = {
  warn: accents.gold,
  timeout: accents.gold,
  kick: accents.error,
  ban: accents.error,
};

/** The line that says what a warning escalated to. */
function escalationLine({ action, warnings, until }: NonNullable<DmNotice['escalation']>) {
  const count = `You now have ${warnings} active warning${warnings === 1 ? '' : 's'}, so you`;
  switch (action) {
    case 'timeout':
      return until
        ? `${count} were also timed out until ${at(until)}.`
        : `${count} were also timed out.`;
    case 'kick':
      return `${count} are also being kicked from the server.`;
    case 'ban':
      return until
        ? `${count} are also being banned from the server until ${at(until)}.`
        : `${count} are also being banned from the server.`;
  }
}

function opening({ action, server, until }: DmNotice): string {
  const name = `**${serverName(server)}**`;
  switch (action) {
    case 'warn':
      return `You received a staff warning in ${name}.`;
    case 'timeout':
      return until
        ? `You were timed out in ${name} until <t:${Math.floor(until / 1000)}:f>.`
        : `You were timed out in ${name}.`;
    case 'kick':
      return `You are being kicked from ${name}.`;
    case 'ban':
      return until
        ? `You are being banned from ${name} until <t:${Math.floor(until / 1000)}:f>.`
        : `You are being banned from ${name}.`;
  }
}

/**
 * The DM to a punished member: what happened, the reason unless staff left it out (or gave none),
 * and the case number. A Components V2 card, so later features can add components such as a button
 * to the same container.
 */
export function noticeMessage(notice: DmNotice): MessageCreateOptions {
  const texts = [opening(notice)];
  if (notice.escalation) texts.push(escalationLine(notice.escalation));
  if (notice.includeReason && notice.reason !== noReason) {
    texts.push(`**Reason:** ${staffText(notice.reason)}`);
  }
  texts.push(
    notice.escalation
      ? `-# Tincazz cases #${notice.caseId} and #${notice.escalation.caseId}`
      : `-# Tincazz case #${notice.caseId}`,
  );
  return {
    components: [card(actionAccents[notice.action], ...texts)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

/** Best effort and bounded, so a slow DM can't hold up a removal. */
export async function sendNotice(
  member: GuildMember,
  message: MessageCreateOptions,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, dmTimeoutMs, false);
  });
  const send = Promise.resolve()
    .then(() => member.send(message))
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
