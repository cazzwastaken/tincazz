import {
  manageChannels,
  panelPermissions,
  threadPermissions,
  ticketAccess,
  ticketLimits,
} from '../../tickets/config.js';
import { andList, type HelpPageContent, type HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🎫',
  label: 'Tickets',
  description: 'Open a private ticket with the staff, handle one, or set up ticket panels',
  summary: () => 'Talk to the staff in a private ticket opened from a panel',
  aliases: ['ticket', 'support', 'transcript', 'transcripts'],
  page,
};

function page(): HelpPageContent {
  const { maxPanels, maxCategories, maxStaffRoles, maxQuestions } = ticketLimits;
  const threadNeeds = andList([...panelPermissions, ...threadPermissions].map(([, name]) => name));
  const channelNeeds = andList(ticketAccess.map(([, name]) => name));
  return {
    title: '# 🎫 Tickets',
    body: [
      [
        '### Open one',
        'Press a button (or pick from the menu) on a ticket panel. Some ticket types ask a few questions first. Your ticket is a private thread or channel only you and the staff see, and the reply links it. Each server sets how many you may have open at once (1 by default).',
        '`/ticket close [reason]` or the **Close** button closes it. You then get a DM with the transcript: everything said in the ticket.',
      ].join('\n'),
      [
        '### Staff',
        `Staff of a ticket have one of its type's staff roles, or Manage Server. **Claim** (or \`/ticket claim\`) takes it on; \`/ticket unclaim\` hands it back (the claimer or Manage Server). \`/ticket add user\` and \`/ticket remove user\` let a member in or out, and \`/ticket rename name\` renames it (Discord allows two renames every 10 minutes). What staff do is said in the ticket for everyone in it.`,
      ].join('\n'),
      [
        '### Set up (Manage Server)',
        '`/tickets setup channel:#support staff-role:@Staff` posts a **Support** panel with one **Open a ticket** button in one step (the Tickets page of `/setup` does the same). `mode:` picks private threads in the panel’s channel (the default) or private channels.',
        `\`/tickets panel create\`, \`edit\`, \`delete\` and \`list\`: up to ${maxPanels} panels, with buttons or a menu. \`/tickets category add\`: up to ${maxCategories} ticket types a panel, each with up to ${maxStaffRoles} staff roles (\`role-add\`), an emoji, a welcome text, a staff ping, and a \`parent\` category for channels. \`/tickets question add\`: up to ${maxQuestions} questions before it opens.`,
        `\`/tickets config transcripts channel:\` posts each closed ticket's transcript in a staff-only channel (one \`@everyone\` can read is refused). \`limit count:\` allows 1 to ${ticketLimits.maxOpenPerMember} open tickets a member. \`autoclose hours:\` closes tickets after that many hours without a member's message (up to ${ticketLimits.maxAutoCloseHours}, 0 is off).`,
      ].join('\n'),
      [
        '### What the bot needs',
        `Threads: ${threadNeeds} in the panel's channel. Channels: ${channelNeeds} server-wide, and those plus ${manageChannels[1]} in the category they open in. New tickets ping a staff role only if anyone may mention it. \`/settings show\` lists what is wrong.`,
      ].join('\n'),
      "-# Deleting a ticket's thread or channel closes it, without a transcript. A member who leaves has their open tickets closed.",
    ],
  };
}
