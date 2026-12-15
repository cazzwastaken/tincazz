import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ContainerBuilder } from 'discord.js';
import { accents, card, cardReply, serverName } from '../ui/index.js';
import { encodeGateVerifyId } from './custom-ids.js';
import type { JoinGate } from './store.js';

const days = (n: number) => `${n.toLocaleString('en-US')} day${n === 1 ? '' : 's'}`;

/** The panel in the gate channel: what to do, and the Verify button. */
export function gatePanelCard({ minAgeDays, ageAction }: JoinGate): ContainerBuilder {
  const lines = ['## Verify to enter', 'Press **Verify** to get access to the rest of the server.'];
  if (minAgeDays > 0 && ageAction === 'block') {
    lines.push(`-# Accounts younger than ${days(minAgeDays)} can't verify yet.`);
  }
  return card(accents.brand, lines.join('\n')).addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(encodeGateVerifyId())
        .setLabel('Verify')
        .setStyle(ButtonStyle.Success),
    ),
  );
}

/** The age check as staff read it. */
export function gateAgeText({ minAgeDays, ageAction }: Pick<JoinGate, 'minAgeDays' | 'ageAction'>) {
  if (minAgeDays === 0) return 'off';
  return ageAction === 'kick'
    ? `accounts younger than ${days(minAgeDays)} are kicked on join`
    : `accounts younger than ${days(minAgeDays)} can't verify yet`;
}

/** The DM a young account gets before the gate kicks it. */
export function gateKickDm(server: string, minAgeDays: number, oldEnough: number, caseId: number) {
  return {
    ...cardReply(
      card(
        accents.error,
        [
          `You are being kicked from **${serverName(server)}** because your Discord account is newer than ${days(minAgeDays)}.`,
          `You can join again from <t:${Math.floor(oldEnough / 1000)}:f>.`,
          `-# Tincazz case #${caseId}`,
        ].join('\n'),
      ),
    ),
    allowedMentions: { parse: [] },
  };
}

export const gateReplies = {
  off: 'Verification is off in this server.',
  oldPanel: "This Verify panel isn't active anymore. Use the current panel to verify.",
  screening:
    "Finish the server's rules screening first (Discord shows it when you join), then press **Verify** again.",
  already: "You're already verified.",
  roleGone: "The verification role doesn't exist anymore. Tell the server's staff.",
  cannotGive: (why: string) =>
    `I can't give the verification role right now, so tell the server's staff: ${why}`,
  tooYoung: (oldEnough: number) =>
    `Your account is too new to verify here. Try again <t:${Math.floor(oldEnough / 1000)}:R>.`,
  failed: "I couldn't give you the role. Try again in a moment, or tell the server's staff.",
  noMember: "I couldn't find you in this server. Try again in a moment.",
  verified: "You're verified. Welcome!",
};

/** The config log line when a deleted channel or role turned the panel off. */
export function gateClearedDetail(what: 'channel' | 'role', previous: JoinGate): string {
  const lines = [
    what === 'channel'
      ? "The join gate's panel channel was deleted, so the Verify panel is off."
      : "The join gate's verification role was deleted, so the Verify panel is off and was removed.",
  ];
  if (previous.minAgeDays > 0) {
    lines.push(
      previous.ageAction === 'kick'
        ? 'The age check still kicks young accounts on join.'
        : 'Its age check only worked at the button, so it is off too.',
    );
  }
  lines.push('Set it up again with `/settings gate set`, and check the gated channels.');
  return lines.join(' ');
}
