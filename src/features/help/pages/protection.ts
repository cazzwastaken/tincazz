import { antinukeLimits } from '../../antinuke/config.js';
import { gateLimits } from '../../gate/config.js';
import { raidLimits } from '../../raid/config.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🚨',
  label: 'Protection',
  description: 'Raid tools, the join gate, the honeypot and anti-nuke',
  summary: () => 'Raid tools, join gate, honeypot and anti-nuke',
  aliases: ['raid', 'gate', 'verify', 'verification', 'honeypot', 'antinuke', 'nuke'],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🚨 Protection',
    body: [
      `### During a raid\nWith Manage Server, \`/raid pause duration:2h\` pauses invites and member DMs (up to 24 hours), \`/raid resume\` ends it and \`/raid status\` shows it. \`/raid ban users:<IDs>\` (also Ban Members) bans up to ${raidLimits.maxTargets} users at once after you confirm: no DMs, and never past your anti-nuke limit.`,
      `### Join gate\nOff until set up. \`/settings gate set channel:#verify role:@Member\` posts a **Verify** button that gives a role. It can't have moderator permissions, even in channel overwrites, or be an auto-role, always-role or jackpot role. Set channel access yourself, and give the role to existing members with \`/role add-all\`. \`/settings gate age days:7\` kicks younger accounts with a DM (up to ${gateLimits.maxAgeDays} days; \`action:block\` only blocks Verify, which \`kick\` also does; \`days:0\` is off). Auto-roles and always-roles wait for the age decision, retried hourly if Discord couldn't check the join before opening a case. Bursts go to the mod log. \`/settings gate clear\` turns it off.`,
      '### Honeypot\nOff until set up. `/settings honeypot set channel:#trap` (Manage Server and Ban Members) posts a warning card in a channel nobody should post in. A member who posts there is banned and unbanned at once, which deletes their last hour of messages: hijacked accounts and spam bots post everywhere. They can rejoin. Staff and the owner only get a DM. `/settings honeypot rename` and `rotate` change the channel name, `clear` stops it.',
      `### Anti-nuke\nOwner/top-role admin: \`/antinuke enable\`. Bans, kicks, prunes and channel or role deletes count per actor. The default of ${antinukeLimits.defaultThreshold} in ${antinukeLimits.defaultWindowSeconds} seconds can quarantine even a non-owner admin stopping a raid, removing moderator roles below the bot and blocking their staff commands. \`mode:alert\` and \`trust\` only alert. The owner and mod log get alerts for access losses and audited role regrants while online. \`status\` flags pending removals; \`restore\` ends one (yourself: \`${prefix}antinuke restore\`).`,
      '-# For raid prevention, keep Discord AutoMod and Safety Setup enabled. See the moderation guide before replacing existing security bots.',
    ],
  };
}
