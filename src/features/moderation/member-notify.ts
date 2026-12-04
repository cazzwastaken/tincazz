import { escapeMarkdown, type GuildMember } from 'discord.js';

const dmTimeoutMs = 3_000;

export const dmSent = ' DM sent.';
export const unconfirmedDm = " I couldn't confirm delivery of the DM.";

/** Best effort and bounded, so a slow DM can't hold up a removal. Never includes the reason. */
export async function sendNotice(
  member: GuildMember,
  notice: string,
  server: string,
  caseId: number,
): Promise<boolean> {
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
