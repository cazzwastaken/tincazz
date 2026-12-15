import type { ContainerBuilder } from 'discord.js';
import { accents, card, discordTime, markdownName } from '../ui/index.js';
import { honeypotConfig, honeypotCopy } from './config.js';

const { emoji } = honeypotConfig;

/** The counter line: total kicks, and when the last one happened (rendered by each client). */
export function honeypotCounter(kicks: number, lastCaughtAt?: number): string {
  const last = lastCaughtAt === undefined ? '' : ` · last ${discordTime(lastCaughtAt)}`;
  return `${emoji} Kicks: ${kicks.toLocaleString('en-US')}${last}`;
}

export function honeypotWarningCard(kicks: number, lastCaughtAt?: number): ContainerBuilder {
  return card(
    accents.error,
    `## ${emoji} ${honeypotCopy.heading}`,
    honeypotCopy.body,
    honeypotCounter(kicks, lastCaughtAt),
  );
}

/**
 * A server name for a DM in the bot's voice: no link, invite, mention markup or formatting (a
 * server can be named `discord.gg/...`), at most Discord's 100 characters.
 */
export function dmServerName(guildName: string): string {
  return markdownName(guildName, { maxGraphemes: 100, fallback: 'the server' });
}

/** The DM that tells the member what happened, as a card. */
function honeypotDmCard(guildName: string, description: string): ContainerBuilder {
  return card(
    accents.gold,
    `## ${emoji} Honeypot triggered`,
    description,
    `-# Automated message sent on behalf of ${dmServerName(guildName)}. Replies are not monitored.`,
  );
}

export function honeypotExemptDm(guildName: string): ContainerBuilder {
  return honeypotDmCard(
    guildName,
    `You posted in the honeypot channel in **${dmServerName(guildName)}**, but you **weren't kicked** because of your server permissions.`,
  );
}

export function honeypotDm(guildName: string): ContainerBuilder {
  return honeypotDmCard(
    guildName,
    `You were **softbanned** from **${dmServerName(guildName)}** for sending a message in the honeypot channel.\n\nYour account may be compromised. [Recover your account](https://support.discord.com/hc/en-us/articles/218410947-My-Discord-Account-was-Hacked-or-Compromised), change your password, enable two-factor authentication, and scan your device for malware. You may rejoin the server afterwards.`,
  );
}

export const honeypotTaken = (id: string, use: 'a log channel' | 'a game channel') =>
  `<#${id}> is the honeypot channel, so it can't be ${use}.`;
export const honeypotAlreadySet = (id: string) => `<#${id}> is already the honeypot.`;
export const honeypotReposted = (id: string) => `Re-posted the honeypot card in <#${id}>.`;
export const honeypotCardCheckFailed = (id: string) =>
  `I couldn't check or re-post the honeypot card in <#${id}>. Make sure I can view, send and manage messages there.`;
export const honeypotSetReply = (id: string) =>
  `Set the honeypot to <#${id}>. Anyone without Manage Messages who posts there is softbanned.`;
export const honeypotClearedReply = 'Cleared the honeypot. The kick total is kept.';
export const honeypotRotationStopped =
  'Its name rotation is off now: turn it on again with `/settings honeypot rotate`.';
export const honeypotNotSet = "The honeypot isn't set.";
export const honeypotNeedsBanMembers =
  'You need the Ban Members permission to set the honeypot: it softbans for staff.';
export const honeypotPostFailed = (id: string) =>
  `I couldn't post in <#${id}>, so nothing changed.`;
