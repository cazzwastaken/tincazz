import { antinukeLimits } from '../../antinuke/config.js';
import { durationText, moderationDurations } from '../../duration/index.js';
import { gateLimits } from '../../gate/config.js';
import { escalationLimits } from '../../moderation/escalation-rules.js';
import { raidLimits } from '../../raid/config.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🛡️',
  label: 'Moderation',
  description: 'Staff actions, case history, appeals, channel controls, the join gate and logs',
  summary: () => 'Staff actions, case history, channel controls, and logs',
  aliases: [
    'mod',
    'warn',
    'ban',
    'purge',
    'cases',
    'logs',
    'gate',
    'appeal',
    'appeals',
    'antinuke',
    'nuke',
    'raid',
    'verify',
    'verification',
  ],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🛡️ Moderation',
    body: [
      '### Members\n`/warn`, `/timeout` (e.g. `30m`, `12h` or `2w`, up to 28 days), `/untimeout`, `/kick`, `/ban`, and `/unban` check permissions and role hierarchy, and each has a `' +
        prefix +
        '` form too. Bans keep messages unless you pick a `delete-hours` choice (1, 24 or 168 hours). `/ban duration:7d` (up to ' +
        durationText(moderationDurations.ban.maxMs) +
        ') sets an automatic end; `/ban` again changes or removes it. An existing ban given an end stays in place if Tincazz can’t check Discord’s audit log (**View Audit Log**). Use `notify:false` to skip a member’s DM or `include-reason:false` to omit its reason; `/settings moderation dm` changes the defaults.',
      '### Cases\n`/case` and `/history` reply privately to staff; history shows who acted and why. Use `/note` for an internal record (`/warn` and `/note` also take a `user-id` for someone who left) or `/revoke-warning` to correct a warning without erasing history. Right-click a user > **Apps** > **Mod history** opens the same private history.',
      '### Dyno import\n`/settings import dyno channel:#dyno-mod-log` previews supported legacy cases. Use `dry-run:false` to save. Imported cases only show to staff who can still read that channel.',
      `### Warning escalation\nOff until set up. \`/settings escalation add warnings:3 action:timeout duration:1d\` makes a warning that brings someone to exactly 3 active warnings also time them out (\`timeout\` up to 28 days, \`kick\`, or \`ban\` with an optional duration), up to ${escalationLimits.maxRules} rules. It applies only if the moderator who warned and the bot both may take that action; otherwise the warning stands and the reply says why.`,
      '### Ban appeals\nOff until set up. `/settings appeals set channel:#appeals` takes a private channel (not the Verify panel) and an optional `ping-role`. Every ban DM then carries the **Appeal** button and is sent by default. One appeal per ban; pressing it again shows where it stands. Staff with Ban Members choose **Accept and unban** or **Deny**: the first decision wins.',
      '### Channels\n`/purge count:50` requires confirmation (`author` limits it to one person). Use `/slowmode` (e.g. `10s`, `5m` or `off`), `/lock`, and `/unlock` in a text channel. A lock only denies `@everyone`; the reply says how many roles or members can still post.',
      `### During a raid\nWith Manage Server, \`/raid pause duration:2h\` pauses invites and member DMs (up to 24 hours), \`/raid resume\` ends it and \`/raid status\` shows it. \`/raid ban users:<IDs>\` (also Ban Members) bans up to ${raidLimits.maxTargets} users at once after you confirm: no DMs, and never past your anti-nuke limit.`,
      `### Join gate\nOff until set up. \`/settings gate set channel:#verify role:@Member\` posts a **Verify** button that gives a role. It can't have moderator permissions, even in channel overwrites, or be an auto-role, always-role or jackpot role. Set channel access yourself, and give the role to existing members with \`/role add-all\`. \`/settings gate age days:7\` kicks younger accounts with a DM (up to ${gateLimits.maxAgeDays} days; \`action:block\` only blocks Verify, which \`kick\` also does; \`days:0\` is off). Auto-roles and always-roles wait for the age decision. Bursts go to the mod log. \`/settings gate clear\` turns it off.`,
      `### Anti-nuke\nOwner/top-role admin: \`/antinuke enable\`. Bans, kicks, prunes and channel or role deletes count per actor. The default of ${antinukeLimits.defaultThreshold} in ${antinukeLimits.defaultWindowSeconds} seconds can quarantine even a non-owner admin stopping a raid, removing moderator roles below the bot and blocking their staff commands. \`mode:alert\` and \`trust\` only alert. The owner and mod log get alerts for access losses and audited role regrants while online. \`status\` flags pending removals; \`restore\` ends one (yourself: \`${prefix}antinuke restore\`).`,
      `### Logs\n\`/settings logs set\` sets the **mod**, **config** and **economy** channels (\`type:all\` shares one), or use \`${prefix}help setup\`. \`/settings logs messages\` shows coverage and opts in to message logs. Content mode includes text, original links and available attachments.`,
      '-# For raid prevention, keep Discord AutoMod and Safety Setup enabled.',
    ],
  };
}
